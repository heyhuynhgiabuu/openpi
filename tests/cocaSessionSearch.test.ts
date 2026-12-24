import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it } from 'vitest'
import { openMultiDurableHarness } from '../server/pi/durable/multiHarness'
import { purgeDeletedDurableConversations } from '../server/services/durablePurge'
import { openUnifiedDatabase } from '../server/services/unifiedDb'
import { runMigrations } from '../server/session/sessionMigration'
import { buildSafeFtsQuery, createSessionSearchIndex } from '../server/session/sessionSearchIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('coca.search SQLite FTS5 session recall', () => {
  it('runs migrations cleanly on a fresh DB before pi_entries exists and sanitizes fuzz queries', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    try {
      await runMigrations(db)
      const index = createSessionSearchIndex(db)
      expect(await index.sync()).toBe(0)
      expect(await index.search({ query: 'hello' })).toEqual([])
      expect(buildSafeFtsQuery('" * a:b -foo NEAR NOT')).toBe('"a" "b" "foo" "NEAR" "NOT"')
      expect(buildSafeFtsQuery('*** "" ::: ---')).toBeNull()
    } finally {
      await db.close()
    }
  })

  it('excludes base64 blobs, excludeFromContext bash, subagents, soft-deleted rows (in SQL before LIMIT), and purges cleanly', async () => {
    const dir = makeTempDir('coca-fts-')
    const db = await openNodeSqliteDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      await runMigrations(db)
      await db.exec(`
        create table pi_conversations (id integer primary key, owner_conversation_id integer, owner_task_id integer);
        create table pi_entries (id integer primary key, conversation_id integer not null, record text not null);
        create table pi_tasks (id integer primary key, conversation_id integer not null);
        create table pi_submissions (id integer primary key, conversation_id integer not null);
        create table pi_documents (id integer primary key, scope_kind text not null, owner_id integer not null);
        create table pi_document_revisions (document_id integer not null, seq integer not null);
        create table pi_record_ids (id integer primary key);
      `)
      await db.run('insert into workspaces(path, display_name) values (?, ?)', dir, 'ws')
      await db.run(
        `insert into sessions(path, session_id, cwd, workspace_path, title, created_at, updated_at, durable_conversation_id)
         values ('durable://1', 's1', ?, ?, 'Live Session', '2026-01-01', '2026-01-01', 1),
                ('durable://2', 's2', ?, ?, 'Deleted Later', '2026-01-01', '2026-01-01', 2)`,
        dir,
        dir,
        dir,
        dir
      )
      await db.run(
        'insert into pi_conversations(id, owner_conversation_id, owner_task_id) values (1, null, null), (2, null, null), (3, 1, 99)'
      )
      const blob = 'A'.repeat(300)
      await db.run(
        'insert into pi_entries(id, conversation_id, record) values (?, ?, ?), (?, ?, ?), (?, ?, ?), (?, ?, ?)',
        10,
        1,
        JSON.stringify({
          kind: 'pi.user',
          model: [{ role: 'user', content: `needle_token live payload ${blob}` }],
        }),
        11,
        1,
        JSON.stringify({
          kind: 'openpi.bash',
          data: { excludeFromContext: true },
          model: [{ role: 'user', content: 'needle_token hidden_bash' }],
        }),
        12,
        2,
        JSON.stringify({
          kind: 'pi.user',
          model: [{ role: 'user', content: 'needle_token soft_deleted_conv' }],
        }),
        13,
        3,
        JSON.stringify({
          kind: 'pi.user',
          model: [{ role: 'user', content: 'needle_token subagent_conv' }],
        })
      )

      const index = createSessionSearchIndex(db)
      expect(await index.sync()).toBe(2)

      // Soft-delete conv 2 AFTER indexing; SQL NOT EXISTS must exclude it BEFORE limit=1!
      await db.run(
        "update sessions set deleted_at = '2026-01-02' where durable_conversation_id = 2"
      )
      const hits = await index.search({ query: 'needle_token', limit: 1 })
      expect(hits).toHaveLength(1)
      expect(hits[0].conversationId).toBe(1)
      expect(hits[0].snippet).not.toContain(blob)

      expect(await index.search({ query: 'hidden_bash' })).toEqual([])
      expect(await index.search({ query: 'subagent_conv' })).toEqual([])
      // FTS5 operators/punctuation are neutralized into literal AND tokens (never syntax errors).
      expect(await index.search({ query: '"needle_token" * a:b -x NEAR' })).toEqual([])
      expect(await index.search({ query: '"needle_token" * :' })).toHaveLength(1)

      // Purge soft-deleted conv 2 and verify FTS rows are removed inside cleanup tx.
      await purgeDeletedDurableConversations(db)
      const remaining = await db.all<{ conversation_id: number }>(
        'select conversation_id from session_search_fts'
      )
      expect(remaining.map((r) => r.conversation_id)).toEqual([1])
    } finally {
      await db.close()
    }
  })

  it('wires deferred coca.search tools via tool_search and enforces conversation/workspace/all authorization', async () => {
    const dir = makeTempDir('coca-search-ext-')
    const otherDir = makeTempDir('coca-search-other-')
    const db = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    const toolOutputs: string[] = []
    try {
      const provider = fauxProvider({
        provider: 'searchmock',
        models: [{ id: 'm1', name: 'M1', reasoning: false }],
      })
      const models = createModels()
      models.setProvider(provider.provider)
      const index = createSessionSearchIndex(db.db)
      const wsMap = new Map<number, string>()
      const harness = await openMultiDurableHarness({
        storage: db.storage,
        models,
        sandbox: 'off',
        policy: false,
        codemode: false,
        subagents: false,
        sessionSearch: {
          searchIndex: index,
          getWorkspacePath: (id) => wsMap.get(id) ?? null,
          isAuthorizedConversation: (id) => wsMap.has(id),
        },
      })
      try {
        const c1 = await harness.createConversation({
          cwd: dir,
          model: { provider: 'searchmock', modelId: 'm1' },
        })
        const c2 = await harness.createConversation({
          cwd: otherDir,
          model: { provider: 'searchmock', modelId: 'm1' },
        })
        wsMap.set(c1.conversationId, dir)
        wsMap.set(c2.conversationId, otherDir)

        provider.setResponses([
          () =>
            fauxAssistantMessage([fauxText('alpha_marker stored')], {
              stopReason: 'stop' as const,
            }),
          () =>
            fauxAssistantMessage([fauxText('beta_other_ws stored')], {
              stopReason: 'stop' as const,
            }),
          () =>
            fauxAssistantMessage(
              [fauxToolCall('tool_search', { query: 'session_search' }, { id: 'ts-1' })],
              { stopReason: 'toolUse' as const }
            ),
          () =>
            fauxAssistantMessage(
              [
                fauxToolCall(
                  'session_search',
                  { query: 'alpha_marker', scope: 'conversation' },
                  { id: 'ss-1' }
                ),
                fauxToolCall(
                  'session_search',
                  { query: 'beta_other_ws', scope: 'workspace' },
                  { id: 'ss-2' }
                ),
                fauxToolCall(
                  'session_read',
                  { conversationId: 99999, limit: 5 },
                  { id: 'sr-deny' }
                ),
              ],
              { stopReason: 'toolUse' as const }
            ),
          (ctx) => {
            toolOutputs.push(JSON.stringify(ctx.messages))
            return fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' as const })
          },
        ])

        await harness.prompt(c1.conversationId, 'alpha_marker intro')
        await harness.prompt(c2.conversationId, 'beta_other_ws intro')
        await db.db.run(
          'insert or ignore into workspaces(path, display_name) values (?, ?), (?, ?)',
          dir,
          'ws1',
          otherDir,
          'ws2'
        )
        await db.db.run(
          `insert into sessions(path, session_id, cwd, workspace_path, title, created_at, updated_at, durable_conversation_id)
           values (?, ?, ?, ?, 'Alpha', '2026-01-01', '2026-01-01', ?),
                  (?, ?, ?, ?, 'Beta', '2026-01-01', '2026-01-01', ?)`,
          `durable://${c1.conversationId}`,
          `s-${c1.conversationId}`,
          dir,
          dir,
          c1.conversationId,
          `durable://${c2.conversationId}`,
          `s-${c2.conversationId}`,
          otherDir,
          otherDir,
          c2.conversationId
        )
        await index.sync()
        const res = await harness.prompt(c1.conversationId, 'recall alpha')
        expect(res.status).toBe('done')
        const joined = toolOutputs.join('\n')
        expect(joined).toContain('alpha_marker')
        expect(joined).not.toContain('beta_other_ws stored')
        expect(joined).toContain('not authorized')
        const readOwn = await index.readEntries({ conversationId: c1.conversationId, limit: 5 })
        expect(readOwn.some((e) => e.text.includes('alpha_marker'))).toBe(true)
        const wsHits = await index.search({ query: 'beta_other_ws', workspacePath: otherDir })
        expect(wsHits.length).toBeGreaterThan(0)
        expect(wsHits.every((h) => h.conversationId === c2.conversationId)).toBe(true)
      } finally {
        await harness.close()
      }
      await db.storage.close(BACKGROUND_CONTEXT).catch(() => undefined)
    } finally {
      await db.close()
    }
  })
})
