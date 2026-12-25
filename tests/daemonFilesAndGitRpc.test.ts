import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import { buildDaemonRpcDispatcher } from '../daemon/rpc'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { GateRegistry } from '../server/remote/gates'
import { captureAgentReviewEvent, clearAgentReviewChanges } from '../server/services/agentReview'
import { closeLocalWorkspaceFileSearch } from '../server/services/localFileSearch'
import { openPermissionStore } from '../server/services/permissionStore'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { createNotificationStore } from '../server/session/notificationStore'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { upsertSessionWorktree } from '../server/session/worktreeStore'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

async function setupEnv() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-rpc-fg-')))
  const dataDir = path.join(root, 'data')
  const agentDir = path.join(root, 'agent')
  const wsDir = path.join(root, 'repo')
  const wtLiveDir = path.join(root, 'wt-live')
  const wtDeletedDir = path.join(root, 'wt-deleted')
  const outsideDir = path.join(root, 'outside')
  for (const dir of [dataDir, agentDir, wsDir, outsideDir]) {
    fs.mkdirSync(dir, { recursive: true })
  }

  fs.writeFileSync(path.join(wsDir, 'README.md'), 'hello needle world\n')
  fs.writeFileSync(path.join(wsDir, '.env'), 'KEY=1\n')
  git(wsDir, 'init', '-b', 'main')
  git(wsDir, 'config', 'user.email', 'test@example.com')
  git(wsDir, 'config', 'user.name', 'Test User')
  git(wsDir, 'add', 'README.md')
  git(wsDir, 'commit', '-m', 'init')
  git(wsDir, 'worktree', 'add', '-b', 'live-wt', wtLiveDir)
  git(wsDir, 'worktree', 'add', '-b', 'dead-wt', wtDeletedDir)

  const db = await openNodeSqliteDatabase(':memory:')
  await db.exec('PRAGMA foreign_keys = ON')
  const sessionIndex = await SessionIndexStore.open(db)
  await sessionIndex.upsertWorkspace(wsDir)

  const seedSession = async (id: number, cwd: string) => {
    await sessionIndex.upsertDurableSession({
      path: `durable://${id}`,
      sessionId: `durable-${id}`,
      durableConversationId: id,
      rootConversationId: id,
      isBranchHead: true,
      cwd,
      workspacePath: wsDir,
      title: `Session ${id}`,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    })
  }
  await seedSession(1, wtLiveDir)
  await seedSession(2, wtDeletedDir)
  await upsertSessionWorktree(db, {
    sessionPath: 'durable://1',
    rootCwd: wsDir,
    worktreePath: wtLiveDir,
    branchName: 'live-wt',
    createdAt: Date.now(),
  })
  await upsertSessionWorktree(db, {
    sessionPath: 'durable://2',
    rootCwd: wsDir,
    worktreePath: wtDeletedDir,
    branchName: 'dead-wt',
    createdAt: Date.now(),
  })
  await sessionIndex.markDurableSessionsDeleted(['durable://2'], '2026-12-20T01:00:00.000Z')

  const permissionStore = await openPermissionStore(db, sessionIndex)
  const notificationStore = createNotificationStore(db)
  const fileTreeEvents: string[] = []
  const gitStatusEvents: string[] = []

  const fakeHost = {
    egressProxy: { isEnabled: () => false },
    providers: { getProviders: () => [], getModels: () => [] },
    createBackgroundConversation: async () => {
      throw new Error('should_not_be_called_for_worktree')
    },
  }

  const dispatcher = buildDaemonRpcDispatcher({
    agentDir,
    dataDir,
    version: '0.11.1',
    sessionIndex,
    permissionStore,
    notificationStore,
    // SAFETY: test double supplies only the host slices used by file/git/review RPCs.
    host: fakeHost as unknown as DurableMainHost,
    uiEvents: createDaemonUiEventController(new GateRegistry()),
    isControlEnabled: () => true,
    resolveDeviceRole: async () => 'owner',
    onSessionIndexChanged: () => undefined,
    onNotificationsChanged: async () => undefined,
    onPermissionsChanged: () => undefined,
    onFileTreeChanged: (cwd) => fileTreeEvents.push(cwd),
    onGitStatusChanged: (cwd) => gitStatusEvents.push(cwd),
    db,
    isConversationAuthorized: async (id) => id === 1 || id === 3,
  })

  cleanups.push(async () => {
    clearAgentReviewChanges(wsDir, 'durable://1')
    clearAgentReviewChanges(wsDir, 'durable://3')
    await closeLocalWorkspaceFileSearch().catch(() => undefined)
    await db.close()
    fs.rmSync(root, { recursive: true, force: true })
  })

  const call = (method: string, params: Record<string, unknown>) =>
    dispatcher.dispatch(method, params, { deviceId: 1 })

  return { wsDir, wtLiveDir, wtDeletedDir, outsideDir, call, fileTreeEvents, gitStatusEvents }
}

describe('daemon files, search, git, and agentReview RPCs', () => {
  it('authorizes live worktrees for files/git while blocking deleted worktrees, outside dirs, and sessions.create on worktrees', async () => {
    const { wsDir, wtLiveDir, wtDeletedDir, outsideDir, call } = await setupEnv()

    expect((await call('files.read', { cwd: wtLiveDir, path: 'README.md' })).status).toBe(200)
    expect((await call('files.read', { cwd: wtDeletedDir, path: 'README.md' })).status).toBe(403)
    expect((await call('files.read', { cwd: outsideDir, path: 'README.md' })).status).toBe(403)

    // Registered workspaces only for sessions.create.
    expect((await call('sessions.create', { cwd: wtLiveDir })).status).toBe(403)

    // Untrusted format and fail-closed destructive/protected mutations + reads.
    fs.writeFileSync(path.join(wsDir, 'id_rsa'), 'PRIVATE_NEEDLE_SECRET\n')
    fs.mkdirSync(path.join(wsDir, '.pi'), { recursive: true })
    fs.writeFileSync(path.join(wsDir, '.pi', 'mcp.json'), '{"token":"secret"}\n')
    fs.mkdirSync(path.join(wsDir, 'dir-src'), { recursive: true })
    fs.writeFileSync(path.join(wsDir, 'dir-src', '.env'), 'NESTED=1\n')
    expect((await call('files.read', { cwd: wsDir, path: '.env' })).status).toBe(403)
    expect((await call('files.read', { cwd: wsDir, path: '.pi/mcp.json' })).status).toBe(403)
    expect(
      (await call('files.rename', { cwd: wsDir, path: '.pi', newName: 'pi-bak' })).status
    ).toBe(403)
    expect(
      (await call('files.rename', { cwd: wsDir, path: 'dir-src', newName: 'd2' })).status
    ).toBe(403)
    expect(
      (await call('files.rename', { cwd: wsDir, path: 'README.md', newName: '.pi' })).status
    ).toBe(403)
    expect((await call('files.read', { cwd: wsDir, path: 'id_rsa' })).status).toBe(403)
    expect((await call('git.diff', { cwd: wsDir, path: '.env' })).status).toBe(403)
    expect((await call('git.diff', { cwd: wsDir, path: 'id_rsa' })).status).toBe(403)
    const headHash = git(wsDir, 'rev-parse', 'HEAD')
    expect(
      (await call('git.commitDiff', { cwd: wsDir, hash: headHash, path: '.env' })).status
    ).toBe(403)
    const grepSecret = await call('search.grep', { cwd: wsDir, query: 'PRIVATE_NEEDLE_SECRET' })
    expect(grepSecret.status).toBe(200)
    expect(grepSecret.body).toEqual({ ok: true, data: [] })
    expect(
      (await call('files.rename', { cwd: wsDir, path: 'README.md', newName: 'bad\0name' })).status
    ).toBe(400)
    expect(
      (await call('files.rename', { cwd: wsDir, path: 'README.md', newName: '.env' })).status
    ).toBe(403)
    expect(
      (await call('files.copy', { cwd: wsDir, path: 'dir-src', target: 'dir-src/sub' })).status
    ).toBe(400)
    expect((await call('git.stage', { cwd: wsDir, path: '../safe.txt' })).status).toBe(400)
    expect((await call('files.format', { cwd: wsDir, path: 'README.md' })).status).toBe(403)
    expect((await call('files.delete', { cwd: wsDir, path: 'README.md' })).status).toBe(403)
    expect(
      (await call('files.write', { cwd: wsDir, path: '.env', content: 'HACK=1' })).status
    ).toBe(403)
    expect(
      (await call('files.rename', { cwd: wsDir, path: '.git/config', newName: 'x' })).status
    ).toBe(403)
    expect((await call('git.discard', { cwd: wsDir, path: 'README.md' })).status).toBe(403)
    const wtRes = await call('git.revertHunk', { cwd: wsDir, path: 'README.md', hunkPatch: 'diff' })
    expect(wtRes.status).toBe(403)
    const badHunk = 'diff --git a/other.ts b/other.ts\n--- a/other.ts\n+++ b/other.ts\n'
    expect(
      (await call('git.stageHunk', { cwd: wsDir, path: 'README.md', hunkPatch: badHunk })).status
    ).toBe(403)
  })

  it('runs real file write, search, git round-trip, and scoped agentReview RPCs', async () => {
    const { wsDir, call, fileTreeEvents, gitStatusEvents } = await setupEnv()

    const writeRes = await call('files.write', {
      cwd: wsDir,
      path: 'note.txt',
      content: 'alpha needle\n',
    })
    expect(writeRes.status).toBe(200)
    expect(fileTreeEvents).toContain(wsDir)
    expect(gitStatusEvents).toContain(wsDir)

    const searchFiles = await call('search.files', { cwd: wsDir, query: 'note' })
    expect(searchFiles.status).toBe(200)
    expect(JSON.stringify(searchFiles.body)).toContain('note.txt')

    const grepRes = await call('search.grep', { cwd: wsDir, query: 'needle' })
    expect(grepRes.status).toBe(200)
    expect(JSON.stringify(grepRes.body)).toContain('README.md')

    expect((await call('git.branch', { cwd: wsDir })).body).toEqual({
      ok: true,
      data: { branch: 'main' },
    })
    expect((await call('git.stage', { cwd: wsDir, path: 'note.txt' })).status).toBe(200)
    expect((await call('git.unstage', { cwd: wsDir, path: 'note.txt' })).status).toBe(200)
    expect((await call('git.stage', { cwd: wsDir, path: 'note.txt' })).status).toBe(200)
    const commitRes = await call('git.commit', {
      cwd: wsDir,
      paths: ['note.txt'],
      message: 'add note',
    })
    expect(commitRes.status).toBe(200)
    const historyRes = await call('git.history', { cwd: wsDir, limit: 5 })
    expect(historyRes.status).toBe(200)
    expect(JSON.stringify(historyRes.body)).toContain('add note')

    // Scoped agentReview: conversation 3 cannot see or revert conversation 1's change.
    const targetFile = path.join(wsDir, 'reviewed.txt')
    fs.writeFileSync(targetFile, 'before\n')
    captureAgentReviewEvent(
      wsDir,
      {
        type: 'tool_execution_start',
        toolCallId: 'tc-1',
        toolName: 'write',
        args: { path: 'reviewed.txt', content: 'after\n' },
      },
      'durable://1'
    )
    fs.writeFileSync(targetFile, 'after\n')
    captureAgentReviewEvent(
      wsDir,
      {
        type: 'tool_execution_end',
        toolCallId: 'tc-1',
        toolName: 'write',
      },
      'durable://1'
    )

    const list1 = await call('agentReview.list', { cwd: wsDir, conversationId: 1 })
    const list3 = await call('agentReview.list', { cwd: wsDir, conversationId: 3 })
    const changes1 = (list1.body as { ok: true; data: { changes: Array<{ id: string }> } }).data
      .changes
    const changes3 = (list3.body as { ok: true; data: { changes: Array<{ id: string }> } }).data
      .changes
    expect(changes1).toHaveLength(1)
    expect(changes3).toHaveLength(0)

    const unauthRev = await call('agentReview.revert', {
      cwd: wsDir,
      conversationId: 3,
      id: changes1[0]?.id ?? 'missing',
    })
    expect(unauthRev.status).toBe(200)
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('after\n')

    const authRev = await call('agentReview.revert', {
      cwd: wsDir,
      conversationId: 1,
      id: changes1[0]?.id ?? 'missing',
    })
    expect(authRev.status).toBe(200)
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('before\n')

    // Unauthorized conversation rejected with 404.
    expect((await call('agentReview.list', { cwd: wsDir, conversationId: 999 })).status).toBe(404)
  }, 20_000)
})
