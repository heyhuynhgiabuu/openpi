import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { afterEach, describe, expect, it } from 'vitest'
import { RemoteDeviceStore } from '../electron/remote/devices'
import { SafeStorageCredentialStore } from '../electron/services/credentials/credentialStore'
import { SqliteModelsStore } from '../electron/services/credentials/modelsCacheStore'
import { purgeDeletedDurableConversations } from '../electron/services/durablePurge'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const dirs: string[] = []
const openDbs: UnifiedDatabase[] = []

function makeEnv(): { dbPath: string; wsDir: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-unified-db-'))
  dirs.push(root)
  return { dbPath: path.join(root, 'openpi.sqlite'), wsDir: path.join(root, 'ws') }
}

const testCipher = {
  isAvailable: async () => true,
  encrypt: async (plaintext: string) => Buffer.from(`enc:${plaintext}`, 'utf-8'),
  decrypt: async (ciphertext: Buffer) => ciphertext.toString('utf-8').replace(/^enc:/, ''),
}

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()
    if (db) await db.close()
  }
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('unifiedDb (Stage 3.1)', () => {
  it('shares one openpi.sqlite queue across host stores and pi_* durable storage (Invariant #3)', async () => {
    const { dbPath, wsDir } = makeEnv()
    const unified = await openUnifiedDatabase(dbPath)
    openDbs.push(unified)

    const sessionIndex = await SessionIndexStore.open(unified.db)
    const ws = await sessionIndex.upsertWorkspace(wsDir)
    const devices = await RemoteDeviceStore.open(unified.db)
    const creds = await SafeStorageCredentialStore.open(unified.db, testCipher)
    const modelsCache = await SqliteModelsStore.open(unified.db)

    // Interleave durable storage commits and host store writes concurrently on the single queue.
    type ConversationId = Parameters<typeof unified.storage.conversation>[0]
    const convId = await unified.storage.mintId<ConversationId>()
    await Promise.all([
      unified.storage.commit(
        [
          [
            {
              type: 'conversation',
              value: {
                id: convId,
              },
            },
          ],
        ],
        () => undefined,
        BACKGROUND_CONTEXT
      ),
      sessionIndex.upsertDurableSession({
        path: 'durable://conv-1',
        sessionId: 'sess-1',
        cwd: ws,
        title: 'Root conversation',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        durableConversationId: Number(convId),
      }),
      devices.create('Phone', 'abc123', new Date()),
      creds.modify('anthropic', async () => ({ type: 'api_key', key: 'sk-test' })),
      modelsCache.write('anthropic', { models: [], checkedAt: Date.now() }),
    ])

    const conv = await unified.storage.conversation(convId, BACKGROUND_CONTEXT)
    expect(conv?.id).toBe(convId)
    expect((await sessionIndex.listSessions({}, null, ws)).map((s) => s.id)).toEqual(['sess-1'])
    expect(await devices.list()).toHaveLength(1)
    expect(await creds.read('anthropic')).toEqual({ type: 'api_key', key: 'sk-test' })
    expect(await modelsCache.read('anthropic')).toEqual({
      models: [],
      checkedAt: expect.any(Number),
    })

    // Closing durable storage alone must NOT close the shared host database.
    await unified.storage.close(BACKGROUND_CONTEXT)
    expect(await devices.list()).toHaveLength(1)
  })

  it('hides subagent child conversations from sidebar listing (Invariant #4)', async () => {
    const { dbPath, wsDir } = makeEnv()
    const unified = await openUnifiedDatabase(dbPath)
    openDbs.push(unified)
    const sessionIndex = await SessionIndexStore.open(unified.db)
    const ws = await sessionIndex.upsertWorkspace(wsDir)
    const now = new Date().toISOString()

    await sessionIndex.upsertDurableSession({
      path: 'durable://root-10',
      sessionId: 'root-10',
      cwd: ws,
      title: 'Main session',
      createdAt: now,
      updatedAt: now,
      durableConversationId: 10,
      rootConversationId: 10,
      ownerTaskId: null,
    })
    await sessionIndex.upsertDurableSession({
      path: 'durable://child-11',
      sessionId: 'child-11',
      cwd: ws,
      title: 'Subagent task',
      createdAt: now,
      updatedAt: now,
      durableConversationId: 11,
      rootConversationId: 10,
      ownerTaskId: 99,
    })

    const listed = await sessionIndex.listSessions({}, null, ws)
    expect(listed.map((s) => s.id)).toEqual(['root-10'])

    // Invariant #4: usage rolls up root + child subagent under one root_conversation_id.
    await unified.db.run(
      `insert into session_entries
         (session_path, entry_id, parent_id, type, timestamp, input_tokens, output_tokens, total_tokens, cost, model, provider)
       values
         ('durable://root-10', 'e1', null, 'message', ?, 100, 50, 150, 0.01, 'claude-sonnet-4', 'anthropic'),
         ('durable://child-11', 'e2', null, 'message', ?, 40, 20, 60, 0.005, 'claude-sonnet-4', 'anthropic')`,
      now,
      now
    )
    const beforeDelete = await sessionIndex.getUsageSummary({ workspacePath: ws })
    expect(beforeDelete.lifetime.sessionCount).toBe(1)
    expect(beforeDelete.lifetime.totalTokens).toBe(210)

    // Soft-deleting the root session also hides its child subagent from usage immediately.
    await sessionIndex.markDurableSessionsDeleted(['durable://root-10'], now)
    const afterDelete = await sessionIndex.getUsageSummary({ workspacePath: ws })
    expect(afterDelete.lifetime.sessionCount).toBe(0)
    expect(afterDelete.lifetime.totalTokens).toBe(0)
  })

  it('purges soft-deleted durable conversations and transitive subagent trees at startup before storage open (Invariant #1)', async () => {
    const { dbPath, wsDir } = makeEnv()
    const first = await openUnifiedDatabase(dbPath)
    openDbs.push(first)
    const sessionIndex = await SessionIndexStore.open(first.db)
    const ws = await sessionIndex.upsertWorkspace(wsDir)

    // Seed parent (100), direct child (101), task-owned subagent child (102 via task 401),
    // unrelated active conversation (200), documents (conversation, task, and session-scoped), and revisions.
    await first.db.run(
      "insert into pi_conversations (id, owner_conversation_id, owner_task_id, record) values (100, null, null, '{}'), (101, 100, null, '{}'), (102, null, 401, '{}'), (200, null, null, '{}')"
    )
    await first.db.run(
      "insert into pi_tasks (id, conversation_id, kind, status, abort_requested, background, record) values (401, 100, 'subagent', 'terminal', 0, 0, '{}'), (402, 200, 'agent', 'terminal', 0, 0, '{}')"
    )
    await first.db.run(
      "insert into pi_submissions (id, conversation_id, request_id, status, record) values (501, 100, null, 'done', '{}'), (502, 200, null, 'done', '{}')"
    )
    await first.db.run(
      "insert into pi_documents (id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record) values (601, 'pi.live', 0, 'k', 'conversation', 100, 1, null, '{}'), (602, 'task.doc', 0, 'k', 'task', 401, 1, null, '{}'), (603, 'session.doc', 0, 'k', 'session', 1, 1, null, '{}')"
    )
    await first.db.run(
      "insert into pi_document_revisions (document_id, seq, kind, version, content) values (601, 1, 'base', 1, '{}'), (602, 1, 'base', 1, '{}'), (603, 1, 'base', 1, '{}')"
    )
    await first.db.run(
      "insert into pi_entries (id, conversation_id, head, commit_seq, record) values (301, 100, null, 1, '{}'), (302, 101, null, 2, '{}'), (304, 102, null, 3, '{}'), (303, 200, null, 4, '{}')"
    )
    await first.db.run(
      "insert into pi_record_ids (id, record_type) values (100, 'conversation'), (101, 'conversation'), (102, 'conversation'), (200, 'conversation'), (301, 'entry'), (302, 'entry'), (303, 'entry'), (304, 'entry'), (401, 'task'), (402, 'task'), (501, 'submission'), (502, 'submission'), (601, 'document'), (602, 'document'), (603, 'document')"
    )

    const now = new Date().toISOString()
    await sessionIndex.upsertDurableSession({
      path: 'durable://100',
      sessionId: '100',
      cwd: ws,
      title: 'To delete',
      createdAt: now,
      updatedAt: now,
      durableConversationId: 100,
    })
    await sessionIndex.upsertDurableSession({
      path: 'durable://102',
      sessionId: '102',
      cwd: ws,
      title: 'Child subagent',
      createdAt: now,
      updatedAt: now,
      durableConversationId: 102,
      rootConversationId: 100,
      ownerTaskId: 401,
    })
    await sessionIndex.upsertDurableSession({
      path: 'durable://200',
      sessionId: '200',
      cwd: ws,
      title: 'Keep me',
      createdAt: now,
      updatedAt: now,
      durableConversationId: 200,
    })
    await sessionIndex.markDurableSessionsDeleted(['durable://100'], now)

    // Soft-deleted session is already hidden from sidebar listing before restart.
    expect((await sessionIndex.listSessions({}, null, ws)).map((s) => s.id)).toEqual(['200'])
    await first.close()

    // Reopen at next startup: startup purge removes 100 + child 101 + task-child 102 before SqliteStorage opens.
    const second = await openUnifiedDatabase(dbPath)
    openDbs.push(second)
    expect(second.purgedConversations).toBe(3)

    const remainingConvs = await second.db.all<{ id: number }>(
      'select id from pi_conversations order by id'
    )
    expect(remainingConvs.map((r) => Number(r.id))).toEqual([200])

    const remainingEntries = await second.db.all<{ id: number }>(
      'select id from pi_entries order by id'
    )
    expect(remainingEntries.map((r) => Number(r.id))).toEqual([303])

    const remainingDocs = await second.db.all<{ id: number }>(
      'select id from pi_documents order by id'
    )
    expect(remainingDocs.map((r) => Number(r.id))).toEqual([603])

    const remainingSessions = await second.db.all<{ session_id: string }>(
      'select session_id from sessions order by session_id'
    )
    expect(remainingSessions.map((r) => r.session_id)).toEqual(['200'])

    // Second purge is an idempotent no-op.
    expect(await purgeDeletedDurableConversations(second.db)).toBe(0)
  })
})
