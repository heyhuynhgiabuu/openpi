import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createWorktree,
  getCurrentBranch,
  isWorktreeDirty,
  removeWorktree,
} from '../electron/git/worktree'
import { captureAgentReviewEvent, clearAgentReviewChanges } from '../electron/services/agentReview'
import { getAgentReviewSummary } from '../electron/services/agentReviewStore'
import {
  getWorkbenchContext,
  setActiveWorkbenchSession,
  updateTerminalOutput,
  updateVisibleFile,
} from '../electron/services/workbenchContext'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import {
  cleanupSessionWorktree,
  getSessionWorktree,
  upsertSessionWorktree,
} from '../electron/session/worktreeStore'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@openpi.dev'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'OpenPi Test'], { cwd: dir })
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir })
  fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n', 'utf-8')
  execFileSync('git', ['add', 'README.md'], { cwd: dir })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Git worktree hardening', () => {
  it('creates a real named branch (not detached HEAD) and refuses to remove dirty worktrees unless forced', async () => {
    const repo = makeTempDir('openpi-wt-repo-')
    const wtRoot = makeTempDir('openpi-wt-out-')
    initGitRepo(repo)
    const wtPath = path.join(wtRoot, 'wt-1')

    const created = await createWorktree({
      repoPath: repo,
      baseBranch: 'main',
      worktreePath: wtPath,
      branchName: 'openpi/abc12345',
    })

    expect(created.branchName).toBe('openpi/abc12345')
    expect(await getCurrentBranch(wtPath)).toBe('openpi/abc12345')
    expect(await isWorktreeDirty(wtPath)).toBe(false)

    // Make the worktree dirty: non-forced removal MUST refuse to destroy uncommitted work.
    fs.writeFileSync(path.join(wtPath, 'uncommitted.txt'), 'keep me', 'utf-8')
    expect(await isWorktreeDirty(wtPath)).toBe(true)

    const skipped = await removeWorktree(repo, wtPath, { force: false })
    expect(skipped).toEqual({ removed: false, skippedDirty: true })
    expect(fs.existsSync(path.join(wtPath, 'uncommitted.txt'))).toBe(true)

    // Clean it up and verify safe removal succeeds.
    fs.unlinkSync(path.join(wtPath, 'uncommitted.txt'))
    expect(await isWorktreeDirty(wtPath)).toBe(false)

    const removed = await removeWorktree(repo, wtPath, { force: false })
    expect(removed).toEqual({ removed: true })
    expect(fs.existsSync(wtPath)).toBe(false)
  }, 20_000)

  it('persists session_worktrees in SQLite without polluting the workspaces table', async () => {
    const dbDir = makeTempDir('openpi-wt-db-')
    const repo = makeTempDir('openpi-wt-root-')
    const wtBase = makeTempDir('openpi-wt-dir-')
    initGitRepo(repo)
    const wtPath = path.join(wtBase, 'wt-2')
    const { branchName } = await createWorktree({
      repoPath: repo,
      baseBranch: 'main',
      worktreePath: wtPath,
    })

    const store = await SessionIndexStore.openPath(path.join(dbDir, 'openpi.sqlite'))
    try {
      await store.upsertWorkspace(repo)
      await store.upsertDurableSession({
        path: 'durable://7',
        sessionId: 'durable-7',
        cwd: wtPath,
        workspacePath: repo,
        title: 'Worktree session',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        durableConversationId: 7,
      })
      await upsertSessionWorktree(store.database, {
        sessionPath: 'durable://7',
        rootCwd: repo,
        worktreePath: wtPath,
        branchName,
        createdAt: Date.now(),
      })

      const workspaces = await store.listWorkspaces()
      expect(workspaces.map((w) => w.path)).toEqual([repo])

      const record = await getSessionWorktree(store.database, 'durable://7')
      expect(record?.worktreePath).toBe(wtPath)
      expect(record?.rootCwd).toBe(repo)
      expect(record?.branchName).toBe(branchName)

      const cleaned = await cleanupSessionWorktree(store.database, 'durable://7')
      expect(cleaned.removed).toBe(true)
      expect(await getSessionWorktree(store.database, 'durable://7')).toBeNull()
    } finally {
      await store.close()
    }
  }, 20_000)
})

describe('session-scoped agentReviewStore & workbenchContext isolation', () => {
  it('isolates agentReviewStore changes per sessionKey in the same workspace', () => {
    const ws = makeTempDir('openpi-review-scope-')
    const fileA = path.join(ws, 'a.ts')
    const fileB = path.join(ws, 'b.ts')
    fs.writeFileSync(fileA, 'const a = 1\n', 'utf-8')
    fs.writeFileSync(fileB, 'const b = 1\n', 'utf-8')

    try {
      captureAgentReviewEvent(
        ws,
        {
          type: 'tool_execution_start',
          toolCallId: 'c1',
          toolName: 'edit',
          args: { path: 'a.ts' },
        },
        'durable://1'
      )
      fs.writeFileSync(fileA, 'const a = 2\n', 'utf-8')
      captureAgentReviewEvent(
        ws,
        { type: 'tool_execution_end', toolCallId: 'c1', toolName: 'edit' },
        'durable://1'
      )

      captureAgentReviewEvent(
        ws,
        {
          type: 'tool_execution_start',
          toolCallId: 'c2',
          toolName: 'edit',
          args: { path: 'b.ts' },
        },
        'durable://2'
      )
      fs.writeFileSync(fileB, 'const b = 2\n', 'utf-8')
      captureAgentReviewEvent(
        ws,
        { type: 'tool_execution_end', toolCallId: 'c2', toolName: 'edit' },
        'durable://2'
      )

      expect(getAgentReviewSummary(ws, 'durable://1').changes.map((c) => c.path)).toEqual(['a.ts'])
      expect(getAgentReviewSummary(ws, 'durable://2').changes.map((c) => c.path)).toEqual(['b.ts'])
    } finally {
      clearAgentReviewChanges(ws, 'durable://1')
      clearAgentReviewChanges(ws, 'durable://2')
    }
  })

  it('isolates workbenchContext visibleFile and terminalOutput across sessions', () => {
    setActiveWorkbenchSession('durable://10')
    updateVisibleFile('src/one.ts', '/repo/src/one.ts')
    updateTerminalOutput('npm test ok')

    setActiveWorkbenchSession('durable://20')
    expect(getWorkbenchContext().visibleFile).toBeNull()
    expect(getWorkbenchContext().terminalOutput).toBeNull()
    updateVisibleFile('src/two.ts', '/repo/src/two.ts')

    setActiveWorkbenchSession('durable://10')
    expect(getWorkbenchContext().visibleFile).toBe('src/one.ts')
    expect(getWorkbenchContext().terminalOutput).toBe('npm test ok')

    setActiveWorkbenchSession(null)
  })
})
