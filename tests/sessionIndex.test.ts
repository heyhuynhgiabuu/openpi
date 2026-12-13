import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import { durableSessionPath } from '../electron/session/durablePath'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const openDbs: SqliteDatabase[] = []
const tempDirs: string[] = []

async function createMemoryStore(): Promise<{ store: SessionIndexStore; db: SqliteDatabase }> {
  const db = await openNodeSqliteDatabase(':memory:')
  openDbs.push(db)
  const store = await SessionIndexStore.open(db)
  return { store, db }
}

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()
    if (db) await db.close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('SessionIndexStore production adapter', () => {
  it('configures and migrates the database during openPath and open', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'openpi-session-index-'))
    tempDirs.push(dir)
    const dbPath = path.join(dir, 'index.sqlite')

    const pathStore = await SessionIndexStore.openPath(dbPath)
    const fk = await pathStore.database.get<{ foreign_keys: number }>('pragma foreign_keys')
    expect(Number(fk?.foreign_keys)).toBe(1)
    const tables = await pathStore.database.all<{ name: string }>(
      "select name from sqlite_master where type = 'table' order by name"
    )
    expect(tables.map((t) => t.name)).toContain('sessions')
    await pathStore.close()

    // Closing an externally-owned store does not close the shared handle.
    const { store, db } = await createMemoryStore()
    await store.close()
    const row = await db.get<{ name: string }>(
      "select name from sqlite_master where type = 'table' and name = 'sessions'"
    )
    expect(row?.name).toBe('sessions')
  })

  it('runs the production workspace upsert with canonical parameters', async () => {
    const { store, db } = await createMemoryStore()
    const workspacePath = path.join(os.tmpdir(), 'openpi-tests', 'project')

    expect(await store.upsertWorkspace(workspacePath)).toBe(workspacePath)

    const row = await db.get<{ path: string; display_name: string; last_opened_at: string | null }>(
      'select path, display_name, last_opened_at from workspaces where path = ?',
      workspacePath
    )
    expect(row).toEqual({
      path: workspacePath,
      display_name: 'project',
      last_opened_at: expect.any(String),
    })
    expect(await store.getLastWorkspace()).toBe(workspacePath)
    expect(await store.listWorkspaces()).toEqual([
      {
        path: workspacePath,
        displayName: 'project',
        lastOpenedAt: row?.last_opened_at ?? null,
        sessionCount: 0,
      },
    ])
  })

  it('runs the production trust update and returns its domain result', async () => {
    const { store, db } = await createMemoryStore()
    const workspacePath = path.join(os.tmpdir(), 'openpi-tests', 'project')

    const result = await store.setWorkspaceTrust(workspacePath, true)

    expect(result.cwd).toBe(workspacePath)
    expect(result.trusted).toBe(true)
    expect(result.trustedAt).toEqual(expect.any(String))
    expect(store.isWorkspaceTrusted(workspacePath)).toBe(true)

    const row = await db.get<{ trusted_at: string | null }>(
      'select trusted_at from workspaces where path = ?',
      workspacePath
    )
    expect(row?.trusted_at).toBe(result.trustedAt)
  })

  it('queries the production store for an indexed session workspace', async () => {
    const { store, db } = await createMemoryStore()
    const workspacePath = await store.upsertWorkspace(path.join(os.tmpdir(), 'openpi-ws-query'))
    await db.run(
      `insert into sessions (path, session_id, cwd, workspace_path, title, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?)`,
      '/sessions/thread.jsonl',
      'sid-1',
      workspacePath,
      workspacePath,
      'thread',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z'
    )

    expect(await store.getSessionWorkspace('/sessions/thread.jsonl')).toBe(workspacePath)
    expect(await store.getSessionWorkspace('/sessions/missing.jsonl')).toBeNull()
  })
  it('markDurableSessionsArchived toggles isDurableSessionArchivedOrDeleted both ways', async () => {
    const { store } = await createMemoryStore()
    const sessionPath = durableSessionPath(42)
    await store.upsertDurableSession({
      path: sessionPath,
      sessionId: 'durable-42',
      cwd: '/tmp/project',
      title: 'Session',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      durableConversationId: 42,
    })
    expect(store.isDurableSessionArchivedOrDeleted(sessionPath)).toBe(false)

    await store.markDurableSessionsArchived([sessionPath], new Date().toISOString())
    expect(store.isDurableSessionArchivedOrDeleted(sessionPath)).toBe(true)

    // Unarchive goes through the same writer with a null timestamp; the
    // refreshed durableMeta must flip the admission guard back off.
    await store.markDurableSessionsArchived([sessionPath], null)
    expect(store.isDurableSessionArchivedOrDeleted(sessionPath)).toBe(false)
  })
})
