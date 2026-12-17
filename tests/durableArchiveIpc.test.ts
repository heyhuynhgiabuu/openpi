import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerSessionArchiveIpc } from '../electron/session/archiveIpc'
import type { DurableMainHost } from '../electron/session/durableMainTypes'
import {
  applySessionValues,
  clearSessionState,
  getDeferredWorkspace,
  getSessionState,
  setOnStopGitMonitoring,
  setSessionHostDurableHost,
  showDeferredWorkspace,
  suspendSessionValues,
} from '../electron/session/sessionHost'
import type { SessionIndexStore } from '../electron/session/sessionIndex'
import { cleanupSessionWorktree, resolveReplacementCwd } from '../electron/session/worktreeStore'
import { IPC } from '../src/lib/ipc'

vi.mock('electron', () => ({
  shell: { trashItem: vi.fn() },
}))

vi.mock('../electron/session/worktreeStore', () => ({
  cleanupSessionWorktree: vi.fn(async () => undefined),
  resolveReplacementCwd: vi.fn(async (_db: unknown, _path: string, cwd: string) => cwd),
}))

type IpcHandler = (event: unknown, raw?: unknown) => unknown
const cascadePaths = ['durable://7', 'durable://8']

function createDurableArchiveHarness(
  overrides: {
    getActiveSessionFile?: () => string | null
    getActiveCwd?: () => string | null
    startSession?: (cwd: string) => Promise<void>
    fallbackToDeferredWorkspace?: (cwd: string) => Promise<void>
  } = {}
) {
  // SAFETY: archiveIpc reads only these lifecycle methods plus database (passed to mocked worktreeStore).
  const sessionIndex = {
    listDurableDeletionTargets: vi.fn(async () => [7, 8]),
    markDurableSessionsArchived: vi.fn(async () => 2),
    markDurableSessionsDeleted: vi.fn(async () => 2),
    listArchivedDurableSessions: vi.fn(async () => []),
    database: null,
  } as unknown as SessionIndexStore
  const abortConversation = vi.fn(async () => undefined)
  const removeActivity = vi.fn(async () => true)
  // SAFETY: archiveIpc uses only abort/remove/restore activity methods on the host.
  const host = {
    abortConversation,
    removeActivity,
    restoreActivity: vi.fn(async () => undefined),
  } as unknown as DurableMainHost
  const handlers = new Map<string, IpcHandler>()
  const startSession = overrides.startSession ?? vi.fn(async () => undefined)
  const fallbackToDeferredWorkspace =
    overrides.fallbackToDeferredWorkspace ?? vi.fn(async () => undefined)

  registerSessionArchiveIpc({
    // SAFETY: archiveIpc only invokes ipcMain.handle() during registration.
    ipcMain: {
      handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
    } as unknown as Parameters<typeof registerSessionArchiveIpc>[0]['ipcMain'],
    getAgentDir: () => '/tmp/openpi-agent',
    getSessionIndex: () => sessionIndex,
    getDurableMainHost: () => host,
    getActiveSessionFile: overrides.getActiveSessionFile ?? (() => null),
    getActiveCwd: overrides.getActiveCwd ?? (() => null),
    startSession,
    fallbackToDeferredWorkspace,
    refreshSessionIndex: vi.fn(async () => undefined),
    emitOutputLine: vi.fn(),
  })

  return {
    handlers,
    sessionIndex,
    abortConversation,
    removeActivity,
    startSession,
    fallbackToDeferredWorkspace,
  }
}

describe('durable archive & delete IPC lifecycle', () => {
  afterEach(() => {
    vi.mocked(cleanupSessionWorktree).mockClear()
    vi.mocked(resolveReplacementCwd).mockReset()
    vi.mocked(resolveReplacementCwd).mockImplementation(async (_db, _p, cwd) => cwd)
    clearSessionState()
    setSessionHostDurableHost(null)
    setOnStopGitMonitoring(() => undefined)
  })

  it('archiving a durable session aborts and drops activity for its cascaded conversation ids', async () => {
    const h = createDurableArchiveHarness()
    const archive = h.handlers.get(IPC.ARCHIVE_SESSIONS)
    if (!archive) throw new Error('Expected ARCHIVE_SESSIONS handler')

    await expect(archive({}, { paths: ['durable://7'] })).resolves.toEqual({
      archived: 2,
      skipped: 0,
    })
    expect(h.sessionIndex.listDurableDeletionTargets).toHaveBeenCalledWith(['durable://7'])
    expect(h.abortConversation.mock.calls).toEqual([[7], [8]])
    expect(h.removeActivity.mock.calls).toEqual([[7], [8]])
    expect(h.sessionIndex.markDurableSessionsArchived).toHaveBeenCalledWith(
      ['durable://7'],
      expect.any(String),
      cascadePaths
    )
  })

  it('archiving an active durable worktree session switches via resolveReplacementCwd without cleaning up worktree', async () => {
    vi.mocked(resolveReplacementCwd).mockResolvedValueOnce('/ws/main-repo')
    const h = createDurableArchiveHarness({
      getActiveSessionFile: () => 'durable://7',
      getActiveCwd: () => '/ws/.worktrees/openpi-7',
    })
    const archive = h.handlers.get(IPC.ARCHIVE_SESSIONS)
    if (!archive) throw new Error('Expected ARCHIVE_SESSIONS handler')

    await expect(archive({}, { paths: ['durable://7'] })).resolves.toEqual({
      archived: 2,
      skipped: 0,
    })
    expect(resolveReplacementCwd).toHaveBeenCalledWith(
      null,
      'durable://7',
      '/ws/.worktrees/openpi-7'
    )
    expect(h.startSession).toHaveBeenCalledWith('/ws/main-repo')
    expect(h.fallbackToDeferredWorkspace).not.toHaveBeenCalled()
    expect(cleanupSessionWorktree).not.toHaveBeenCalled()
  })

  it('falls back to deferred workspace when active archive or delete replacement fails', async () => {
    vi.mocked(resolveReplacementCwd).mockResolvedValue('/ws/main-repo')
    const startSession = vi.fn(async () => {
      throw new Error('signed out')
    })
    const h = createDurableArchiveHarness({
      getActiveSessionFile: () => 'durable://7',
      getActiveCwd: () => '/ws/.worktrees/openpi-7',
      startSession,
    })
    const archive = h.handlers.get(IPC.ARCHIVE_SESSIONS)
    const del = h.handlers.get(IPC.DELETE_SESSION)
    if (!archive || !del) throw new Error('Expected archive/delete handlers')

    await expect(archive({}, { paths: ['durable://7'] })).resolves.toEqual({
      archived: 2,
      skipped: 0,
    })
    await expect(del({}, { path: 'durable://7' })).resolves.toEqual({ deleted: 1, failed: 0 })
    expect(h.fallbackToDeferredWorkspace).toHaveBeenNthCalledWith(1, '/ws/main-repo')
    expect(h.fallbackToDeferredWorkspace).toHaveBeenNthCalledWith(2, '/ws/main-repo')
  })

  it('skips deferred fallback when a concurrent switch moved to another live session', async () => {
    let activeFile: string | null = 'durable://7'
    const startSession = vi.fn(async () => {
      activeFile = 'durable://99'
      throw new Error('superseded')
    })
    const h = createDurableArchiveHarness({
      getActiveSessionFile: () => activeFile,
      getActiveCwd: () => '/ws/repo',
      startSession,
    })
    const archive = h.handlers.get(IPC.ARCHIVE_SESSIONS)
    if (!archive) throw new Error('Expected ARCHIVE_SESSIONS handler')

    await expect(archive({}, { paths: ['durable://7'] })).resolves.toEqual({
      archived: 2,
      skipped: 0,
    })
    expect(h.fallbackToDeferredWorkspace).not.toHaveBeenCalled()
  })

  it('sessionHost deferred fallback clears restored active session, stops git monitoring, and installs deferred cwd', async () => {
    const stopGit = vi.fn()
    setOnStopGitMonitoring(stopGit)
    applySessionValues({
      cwd: '/ws/.worktrees/openpi-7',
      sessionFile: 'durable://7',
      sessionId: '7',
      sessionName: 'Archived thread',
      model: null,
      thinkingLevel: null,
    })
    expect(getSessionState()?.sessionFile).toBe('durable://7')

    suspendSessionValues()
    clearSessionState()
    await showDeferredWorkspace('/ws/main-repo')

    expect(stopGit).toHaveBeenCalledTimes(1)
    expect(getSessionState()).toBeNull()
    expect(getDeferredWorkspace()).toBe('/ws/main-repo')
  })

  it('deleting one durable session aborts and drops activity for its cascaded conversation ids', async () => {
    const h = createDurableArchiveHarness()
    const deleteSession = h.handlers.get(IPC.DELETE_SESSION)
    if (!deleteSession) throw new Error('Expected DELETE_SESSION handler')

    await expect(deleteSession({}, { path: 'durable://7' })).resolves.toEqual({
      deleted: 1,
      failed: 0,
    })
    expect(h.abortConversation.mock.calls).toEqual([[7], [8]])
    expect(h.removeActivity.mock.calls).toEqual([[7], [8]])
    expect(h.sessionIndex.markDurableSessionsDeleted).toHaveBeenCalledWith(
      ['durable://7'],
      expect.any(String),
      cascadePaths
    )
  })

  it('bulk durable deletion also drops activity for cascaded conversation ids', async () => {
    const h = createDurableArchiveHarness()
    const deleteSessions = h.handlers.get(IPC.DELETE_SESSIONS)
    if (!deleteSessions) throw new Error('Expected DELETE_SESSIONS handler')

    await expect(deleteSessions({}, { paths: ['durable://7'] })).resolves.toEqual({
      deleted: 2,
      failed: 0,
    })
    expect(h.removeActivity.mock.calls).toEqual([[7], [8]])
    expect(h.sessionIndex.markDurableSessionsDeleted).toHaveBeenCalledWith(
      ['durable://7'],
      expect.any(String),
      cascadePaths
    )
  })
})
