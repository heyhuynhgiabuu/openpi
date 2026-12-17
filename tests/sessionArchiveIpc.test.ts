import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { shell } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerSessionArchiveIpc } from '../electron/session/archiveIpc'
import type { DurableMainHost } from '../electron/session/durableMainTypes'
import type { SessionIndexStore } from '../electron/session/sessionIndex'
import { IPC } from '../src/lib/ipc'

vi.mock('electron', () => ({
  shell: { trashItem: vi.fn() },
}))

vi.mock('../electron/session/worktreeStore', () => ({
  cleanupSessionWorktree: vi.fn(async () => undefined),
  resolveReplacementCwd: vi.fn(async (_db: unknown, _path: string, cwd: string) => cwd),
}))

type IpcHandler = (event: unknown, raw?: unknown) => unknown

interface Fixture {
  agentDir: string
  handlers: Map<string, IpcHandler>
}

function createFixture(
  agentDir: string,
  overrides: {
    sessionIndex?: SessionIndexStore
    durableMainHost?: DurableMainHost
  } = {}
): Fixture {
  const handlers = new Map<string, IpcHandler>()
  const deps: Parameters<typeof registerSessionArchiveIpc>[0] = {
    // SAFETY: the object implements only the handle() surface archiveIpc registers on.
    ipcMain: {
      handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
    } as unknown as Parameters<typeof registerSessionArchiveIpc>[0]['ipcMain'],
    getAgentDir: () => agentDir,
    getSessionIndex: () => overrides.sessionIndex ?? null,
    getDurableMainHost: () => overrides.durableMainHost ?? null,
    getActiveSessionFile: () => null,
    getActiveCwd: () => null,
    startSession: vi.fn(),
    refreshSessionIndex: vi.fn(),
    emitOutputLine: vi.fn(),
  }
  registerSessionArchiveIpc(deps)
  return { agentDir, handlers }
}

function durableLifecycleFixture() {
  // SAFETY: archiveIpc reads only these lifecycle methods plus database (passed to the mocked cleanup).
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
  return { sessionIndex, host, abortConversation, removeActivity }
}

const cascadePaths = ['durable://7', 'durable://8']

describe('session archive path authorization', () => {
  let tempDir: string
  let agentDir: string
  let sessionDir: string

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-session-archive-'))
    agentDir = path.join(tempDir, 'agent')
    sessionDir = path.join(agentDir, 'sessions', 'workspace')
    fs.mkdirSync(sessionDir, { recursive: true })
  })

  afterEach(() => {
    vi.mocked(shell.trashItem).mockReset()
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('archives a regular session file inside the canonical sessions directory', async () => {
    const filePath = path.join(sessionDir, 'valid.jsonl')
    fs.writeFileSync(filePath, '{}\n')
    const { handlers } = createFixture(agentDir)
    const archive = handlers.get(IPC.ARCHIVE_SESSIONS)
    if (!archive) throw new Error('Expected ARCHIVE_SESSIONS handler')

    await expect(archive({}, { paths: [filePath] })).resolves.toEqual({ archived: 1, skipped: 0 })
    expect(fs.existsSync(`${filePath}.archived`)).toBe(true)
  })

  it('does not overwrite an existing archived session', async () => {
    const filePath = path.join(sessionDir, 'duplicate.jsonl')
    const archivedPath = `${filePath}.archived`
    fs.writeFileSync(filePath, 'current\n')
    fs.writeFileSync(archivedPath, 'existing archive\n')
    const { handlers } = createFixture(agentDir)
    const archive = handlers.get(IPC.ARCHIVE_SESSIONS)
    if (!archive) throw new Error('Expected ARCHIVE_SESSIONS handler')

    await expect(archive({}, { paths: [filePath] })).resolves.toEqual({ archived: 0, skipped: 1 })
    expect(fs.readFileSync(archivedPath, 'utf-8')).toBe('existing archive\n')
    expect(fs.existsSync(filePath)).toBe(true)
  })

  it('rejects a session path outside the canonical sessions directory', async () => {
    const outsidePath = path.join(tempDir, 'outside.jsonl')
    fs.writeFileSync(outsidePath, '{}\n')
    const { handlers } = createFixture(agentDir)
    const archive = handlers.get(IPC.ARCHIVE_SESSIONS)
    if (!archive) throw new Error('Expected ARCHIVE_SESSIONS handler')

    await expect(archive({}, { paths: [outsidePath] })).resolves.toEqual({
      archived: 0,
      skipped: 1,
    })
    expect(fs.existsSync(outsidePath)).toBe(true)
    expect(fs.existsSync(`${outsidePath}.archived`)).toBe(false)
  })

  it('rejects a symlinked session file', async () => {
    const outsidePath = path.join(tempDir, 'outside.jsonl')
    const linkPath = path.join(sessionDir, 'linked.jsonl')
    fs.writeFileSync(outsidePath, '{}\n')
    fs.symlinkSync(outsidePath, linkPath)
    const { handlers } = createFixture(agentDir)
    const archive = handlers.get(IPC.ARCHIVE_SESSIONS)
    if (!archive) throw new Error('Expected ARCHIVE_SESSIONS handler')

    await expect(archive({}, { paths: [linkPath] })).resolves.toEqual({ archived: 0, skipped: 1 })
    expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true)
  })

  it('lists archived items with a title — index title for durable, filename for legacy', async () => {
    const legacyPath = path.join(sessionDir, 'thread-name.jsonl')
    fs.writeFileSync(`${legacyPath}.archived`, '{}\n')
    const { sessionIndex } = durableLifecycleFixture()
    vi.mocked(sessionIndex.listArchivedDurableSessions).mockResolvedValue([
      {
        path: 'durable://7',
        title: 'Durable thread title',
        workspacePath: '/ws/alpha',
        archivedAt: '2026-01-02T00:00:00.000Z',
      },
    ])
    const { handlers } = createFixture(agentDir, { sessionIndex })
    const listArchived = handlers.get(IPC.LIST_ARCHIVED_SESSIONS)
    if (!listArchived) throw new Error('Expected LIST_ARCHIVED_SESSIONS handler')

    // SAFETY: the handler returns a schema-validated ArchivedSessionItem[];
    // the fake IpcHandler signature erases the payload type.
    const items = (await listArchived({})) as { archivedPath: string; title: string }[]
    expect(items.find((i) => i.archivedPath === 'durable://7')?.title).toBe('Durable thread title')
    expect(items.find((i) => i.archivedPath === `${legacyPath}.archived`)?.title).toBe(
      'thread-name'
    )
  })

  it('does not list archived sessions through a symlinked directory', async () => {
    const outsideDir = path.join(tempDir, 'outside-sessions')
    fs.mkdirSync(outsideDir)
    fs.writeFileSync(path.join(outsideDir, 'leaked.jsonl.archived'), '{}\n')
    fs.symlinkSync(outsideDir, path.join(agentDir, 'sessions', 'linked-workspace'))
    const { handlers } = createFixture(agentDir)
    const listArchived = handlers.get(IPC.LIST_ARCHIVED_SESSIONS)
    if (!listArchived) throw new Error('Expected LIST_ARCHIVED_SESSIONS handler')

    expect(await listArchived({})).toEqual([])
  })

  it('does not overwrite an existing live session when unarchiving', async () => {
    const livePath = path.join(sessionDir, 'duplicate.jsonl')
    const archivedPath = `${livePath}.archived`
    fs.writeFileSync(livePath, 'current\n')
    fs.writeFileSync(archivedPath, 'archive\n')
    const { handlers } = createFixture(agentDir)
    const unarchive = handlers.get(IPC.UNARCHIVE_SESSIONS)
    if (!unarchive) throw new Error('Expected UNARCHIVE_SESSIONS handler')

    await unarchive({}, { paths: [archivedPath] })

    expect(fs.readFileSync(livePath, 'utf-8')).toBe('current\n')
    expect(fs.existsSync(archivedPath)).toBe(true)
  })

  it('does not delete a symlinked session file', async () => {
    const outsidePath = path.join(tempDir, 'outside.jsonl.archived')
    const linkPath = path.join(sessionDir, 'linked.jsonl.archived')
    fs.writeFileSync(outsidePath, '{}\n')
    fs.symlinkSync(outsidePath, linkPath)
    const { handlers } = createFixture(agentDir)
    const deleteSession = handlers.get(IPC.DELETE_SESSION)
    if (!deleteSession) throw new Error('Expected DELETE_SESSION handler')

    await expect(deleteSession({}, { path: linkPath })).resolves.toEqual({ deleted: 0, failed: 1 })
    expect(shell.trashItem).not.toHaveBeenCalled()
  })

  it('does not delete a session through a symlinked parent directory', async () => {
    const outsideDir = path.join(tempDir, 'outside-sessions')
    const outsidePath = path.join(outsideDir, 'outside.jsonl.archived')
    fs.mkdirSync(outsideDir)
    fs.writeFileSync(outsidePath, '{}\n')
    const linkedDir = path.join(agentDir, 'sessions', 'linked-workspace')
    fs.symlinkSync(outsideDir, linkedDir)
    const { handlers } = createFixture(agentDir)
    const deleteSession = handlers.get(IPC.DELETE_SESSION)
    if (!deleteSession) throw new Error('Expected DELETE_SESSION handler')

    await expect(
      deleteSession({}, { path: path.join(linkedDir, 'outside.jsonl.archived') })
    ).resolves.toEqual({
      deleted: 0,
      failed: 1,
    })
    expect(shell.trashItem).not.toHaveBeenCalled()
  })

  it('does not overwrite an archived session while deleting a live session', async () => {
    const livePath = path.join(sessionDir, 'duplicate.jsonl')
    const archivedPath = `${livePath}.archived`
    fs.writeFileSync(livePath, 'current\n')
    fs.writeFileSync(archivedPath, 'existing archive\n')
    const { handlers } = createFixture(agentDir)
    const deleteSession = handlers.get(IPC.DELETE_SESSION)
    if (!deleteSession) throw new Error('Expected DELETE_SESSION handler')

    await expect(deleteSession({}, { path: livePath })).resolves.toEqual({ deleted: 0, failed: 1 })
    expect(fs.readFileSync(livePath, 'utf-8')).toBe('current\n')
    expect(fs.readFileSync(archivedPath, 'utf-8')).toBe('existing archive\n')
    expect(shell.trashItem).not.toHaveBeenCalled()
  })

  it('rejects unarchiving a path outside the canonical sessions directory', async () => {
    const outsidePath = path.join(tempDir, 'outside.jsonl.archived')
    fs.writeFileSync(outsidePath, '{}\n')
    const { handlers } = createFixture(agentDir)
    const unarchive = handlers.get(IPC.UNARCHIVE_SESSIONS)
    if (!unarchive) throw new Error('Expected UNARCHIVE_SESSIONS handler')

    await unarchive({}, { paths: [outsidePath] })

    expect(fs.existsSync(outsidePath)).toBe(true)
    expect(fs.existsSync(outsidePath.slice(0, -'.archived'.length))).toBe(false)
  })

  it('archiving a durable session aborts and drops activity for its cascaded conversation ids', async () => {
    const lifecycle = durableLifecycleFixture()
    const { handlers } = createFixture(agentDir, {
      sessionIndex: lifecycle.sessionIndex,
      durableMainHost: lifecycle.host,
    })
    const archive = handlers.get(IPC.ARCHIVE_SESSIONS)
    if (!archive) throw new Error('Expected ARCHIVE_SESSIONS handler')

    await expect(archive({}, { paths: ['durable://7'] })).resolves.toEqual({
      archived: 2,
      skipped: 0,
    })
    expect(lifecycle.sessionIndex.listDurableDeletionTargets).toHaveBeenCalledWith(['durable://7'])
    expect(lifecycle.abortConversation.mock.calls).toEqual([[7], [8]])
    expect(lifecycle.removeActivity.mock.calls).toEqual([[7], [8]])
    expect(lifecycle.sessionIndex.markDurableSessionsArchived).toHaveBeenCalledWith(
      ['durable://7'],
      expect.any(String),
      cascadePaths
    )
  })

  it('archiving an active durable worktree session switches via resolveReplacementCwd without cleaning up worktree', async () => {
    const { cleanupSessionWorktree, resolveReplacementCwd } =
      await import('../electron/session/worktreeStore')
    vi.mocked(resolveReplacementCwd).mockResolvedValueOnce('/ws/main-repo')
    vi.mocked(cleanupSessionWorktree).mockClear()
    const lifecycle = durableLifecycleFixture()
    const startSession = vi.fn(async () => undefined)
    const handlers = new Map<string, IpcHandler>()
    registerSessionArchiveIpc({
      ipcMain: {
        handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
      } as unknown as Parameters<typeof registerSessionArchiveIpc>[0]['ipcMain'],
      getAgentDir: () => agentDir,
      getSessionIndex: () => lifecycle.sessionIndex,
      getDurableMainHost: () => lifecycle.host,
      getActiveSessionFile: () => 'durable://7',
      getActiveCwd: () => '/ws/.worktrees/openpi-7',
      startSession,
      refreshSessionIndex: vi.fn(),
      emitOutputLine: vi.fn(),
    })
    const archive = handlers.get(IPC.ARCHIVE_SESSIONS)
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
    expect(startSession).toHaveBeenCalledWith('/ws/main-repo')
    expect(cleanupSessionWorktree).not.toHaveBeenCalled()
  })

  it('deleting one durable session aborts and drops activity for its cascaded conversation ids', async () => {
    const lifecycle = durableLifecycleFixture()
    const { handlers } = createFixture(agentDir, {
      sessionIndex: lifecycle.sessionIndex,
      durableMainHost: lifecycle.host,
    })
    const deleteSession = handlers.get(IPC.DELETE_SESSION)
    if (!deleteSession) throw new Error('Expected DELETE_SESSION handler')

    await expect(deleteSession({}, { path: 'durable://7' })).resolves.toEqual({
      deleted: 1,
      failed: 0,
    })
    expect(lifecycle.abortConversation.mock.calls).toEqual([[7], [8]])
    expect(lifecycle.removeActivity.mock.calls).toEqual([[7], [8]])
    expect(lifecycle.sessionIndex.markDurableSessionsDeleted).toHaveBeenCalledWith(
      ['durable://7'],
      expect.any(String),
      cascadePaths
    )
  })

  it('bulk durable deletion also drops activity for cascaded conversation ids', async () => {
    const lifecycle = durableLifecycleFixture()
    const { handlers } = createFixture(agentDir, {
      sessionIndex: lifecycle.sessionIndex,
      durableMainHost: lifecycle.host,
    })
    const deleteSessions = handlers.get(IPC.DELETE_SESSIONS)
    if (!deleteSessions) throw new Error('Expected DELETE_SESSIONS handler')

    await expect(deleteSessions({}, { paths: ['durable://7'] })).resolves.toEqual({
      deleted: 2,
      failed: 0,
    })
    expect(lifecycle.removeActivity.mock.calls).toEqual([[7], [8]])
    expect(lifecycle.sessionIndex.markDurableSessionsDeleted).toHaveBeenCalledWith(
      ['durable://7'],
      expect.any(String),
      cascadePaths
    )
  })
})
