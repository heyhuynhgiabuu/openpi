import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openUnifiedDatabase } from '../server/services/unifiedDb'
import { createDurableCommandDeps } from '../server/session/durableCommandDeps'
import {
  dispatchDurableCommand,
  type ActiveDurableContext,
  type DurableMainCommandDeps,
} from '../server/session/durableMainCommands'
import { durableSessionPath } from '../server/session/durablePath'
import { canonicalizePath } from '../server/session/sessionEntryUtils'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { getSessionWorktree, upsertSessionWorktree } from '../server/session/worktreeStore'
import type { SessionReady } from '../src/lib/ipc'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Slice 4: Forking v2 guards and worktree propagation', () => {
  it('guards leaf-fork while streaming and subagent forks, but allows entryId fork while streaming', async () => {
    const baseActive = (overrides: Partial<ActiveDurableContext> = {}): ActiveDurableContext => ({
      conversationId: 10,
      rootConversationId: 10,
      ownerTaskId: null,
      sessionId: 'durable-10',
      cwd: '/tmp/ws',
      startedAt: new Date().toISOString(),
      sessionName: null,
      model: null,
      thinkingLevel: 'off',
      thinkingLevels: [],
      streaming: false,
      ...overrides,
    })

    const makeDeps = (active: ActiveDurableContext): DurableMainCommandDeps => ({
      getActive: () => active,
      getHarness: async () =>
        ({ fork: vi.fn(async () => 20) }) as unknown as Awaited<
          ReturnType<DurableMainCommandDeps['getHarness']>
        >,
      getModelsRuntime: async () =>
        ({}) as unknown as Awaited<ReturnType<DurableMainCommandDeps['getModelsRuntime']>>,
      getAgentDir: () => '/tmp',
      emitMessage: vi.fn(),
      log: vi.fn(),
      syncActiveSessionRow: vi.fn(async () => undefined),
      openForkedConversation: vi.fn(async (id, _root, cwd, parentPath): Promise<SessionReady> => ({
        cwd,
        sessionFile: durableSessionPath(id),
        sessionId: `durable-${id}`,
        sessionName: null,
        model: null,
        thinkingLevel: 'off',
        parentSessionPath: parentPath,
      })),
      switchActiveBranch: vi.fn(async () => ({}) as SessionReady),
      reloadActive: vi.fn(async () => ({}) as SessionReady),
    })

    await expect(
      dispatchDurableCommand(
        { type: 'fork_session', workspaceTrusted: true, requestId: 'r1' },
        makeDeps(baseActive({ streaming: true }))
      )
    ).rejects.toThrow('Cannot fork while a response is streaming')

    await expect(
      dispatchDurableCommand(
        { type: 'fork_session', entryId: 'e1', workspaceTrusted: true, requestId: 'r2' },
        makeDeps(baseActive({ ownerTaskId: 99 }))
      )
    ).rejects.toThrow('Cannot fork a subagent session')

    const streamingMsgDeps = makeDeps(baseActive({ streaming: true }))
    const res = await dispatchDurableCommand(
      { type: 'fork_session', entryId: 'e1', workspaceTrusted: true, requestId: 'r3' },
      streamingMsgDeps
    )
    expect(res?.type).toBe('session_ready')
    expect(streamingMsgDeps.openForkedConversation).toHaveBeenCalledWith(
      20,
      20,
      '/tmp/ws',
      durableSessionPath(10),
      undefined
    )
  })

  it('copies session_worktrees on worktree fork and preserves parentSessionPath on switchActiveBranch', async () => {
    const rootDir = makeTempDir('openpi-wt-root-')
    const wtDir = makeTempDir('openpi-wt-dir-')
    const adminDir = path.join(rootDir, '.git', 'worktrees', 'wt')
    fs.mkdirSync(adminDir, { recursive: true })
    fs.writeFileSync(path.join(wtDir, '.git'), `gitdir: ${adminDir}\n`)
    fs.writeFileSync(path.join(adminDir, 'gitdir'), `${path.join(wtDir, '.git')}\n`)
    const db = await openUnifiedDatabase(path.join(rootDir, 'coca.sqlite'))
    try {
      const store = await SessionIndexStore.open(db.db)
      const parentPath = durableSessionPath(1)
      await upsertSessionWorktree(db.db, {
        sessionPath: parentPath,
        rootCwd: rootDir,
        worktreePath: wtDir,
        branchName: 'wt/feat',
        createdAt: Date.now(),
      })

      let currentActive: ActiveDurableContext | null = null
      const attach = vi.fn(async (params) => {
        currentActive = {
          conversationId: params.conversationId,
          rootConversationId: params.rootConversationId,
          ownerTaskId: null,
          sessionId: params.sessionId,
          cwd: params.cwd,
          workspacePath: params.workspacePath,
          parentSessionPath: params.parentSessionPath ?? null,
          startedAt: params.startedAt,
          sessionName: null,
          model: null,
          thinkingLevel: 'off',
          thinkingLevels: [],
          streaming: false,
        }
        return {
          cwd: params.cwd,
          sessionFile: durableSessionPath(params.conversationId),
          sessionId: params.sessionId,
          sessionName: null,
          model: null,
          thinkingLevel: 'off',
          parentSessionPath: params.parentSessionPath ?? null,
        } as SessionReady
      })

      const cmdDeps = createDurableCommandDeps({
        getActive: () => currentActive,
        isClosed: () => false,
        getHarness: vi.fn(),
        getModelsRuntime: vi.fn(),
        sessionIndex: store,
        host: { getAgentDir: () => rootDir, emitSidecarMessage: vi.fn(), log: vi.fn() },
        syncActiveSessionRow: vi.fn(async () => undefined),
        attach,
      })

      const expectedRoot = canonicalizePath(rootDir)
      const ready = await cmdDeps.openForkedConversation(2, 2, wtDir, parentPath, rootDir)
      expect(ready.rootCwd).toBe(expectedRoot)
      expect(ready.worktreeBranch).toBe('wt/feat')
      const copiedWt = await getSessionWorktree(db.db, durableSessionPath(2))
      expect(copiedWt?.branchName).toBe('wt/feat')
      expect(copiedWt?.worktreePath).toBe(wtDir)

      await cmdDeps.switchActiveBranch(3, 2, wtDir, expectedRoot, parentPath)
      expect(attach).toHaveBeenLastCalledWith(
        expect.objectContaining({
          conversationId: 3,
          parentSessionPath: parentPath,
          workspacePath: expectedRoot,
        })
      )
    } finally {
      await db.close()
    }
  })
})
