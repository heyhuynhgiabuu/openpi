// @vitest-environment jsdom
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildSearchRpcMethods } from '../daemon/rpc/searchMethods'
import { createCocaSearchExtension } from '../server/pi/durable/sessionSearch'
import { purgeDeletedDurableConversations } from '../server/services/durablePurge'
import { runMigrations } from '../server/session/sessionMigration'
import { createSessionSearchIndex } from '../server/session/sessionSearchIndex'
import { CommandPalette } from '../src/components/CommandPalette'
import type { SessionListItem } from '../src/lib/ipc'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.unstubAllGlobals()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('coca.search edge regressions (SQL join, archived pre-LIMIT, !piExists purge, RPC, CommandPalette)', () => {
  it('excludes archived rows pre-LIMIT, self-heals entries indexed before sessions row, pages readEntries past non-text rows, and purges FTS when !piExists', async () => {
    const dir = makeTempDir('coca-fts-edge-')
    const ws = path.join(dir, 'ws')
    fs.mkdirSync(ws, { recursive: true })
    const symlinkWs = path.join(dir, 'ws-link')
    fs.symlinkSync(ws, symlinkWs, process.platform === 'win32' ? 'junction' : 'dir')
    const db = await openNodeSqliteDatabase(path.join(dir, 'coca.sqlite'))
    try {
      await runMigrations(db)
      await db.exec(
        'create table pi_entries (id integer primary key, conversation_id integer not null, record text not null)'
      )
      await db.run(
        'insert into pi_entries(id, conversation_id, record) values (?, ?, ?), (?, ?, ?), (?, ?, ?), (?, ?, ?), (?, ?, ?)',
        1,
        1,
        JSON.stringify({ kind: 'pi.user', model: [{ role: 'user', content: 'echo_word active' }] }),
        2,
        2,
        JSON.stringify({
          kind: 'pi.user',
          model: [{ role: 'user', content: 'echo_word echo_word echo_word archived' }],
        }),
        3,
        3,
        JSON.stringify({ kind: 'pi.toolResult', model: [{ role: 'toolResult', content: 'skip' }] }),
        4,
        3,
        JSON.stringify({ kind: 'pi.toolResult', model: [{ role: 'toolResult', content: 'skip' }] }),
        5,
        3,
        JSON.stringify({ kind: 'pi.user', model: [{ role: 'user', content: 'after_skips' }] })
      )
      const index = createSessionSearchIndex(db)
      // Sync BEFORE sessions rows exist — must self-heal via live SQL join later.
      expect(await index.sync()).toBe(3)
      await db.run(
        'insert into workspaces(path, display_name, last_opened_at) values (?, ?, ?)',
        ws,
        'ws',
        '2026-01-01T00:00:00.000Z'
      )
      await db.run(
        `insert into sessions(path, session_id, cwd, workspace_path, title, created_at, updated_at, durable_conversation_id, archived_at)
         values ('durable://1', 's1', ?, ?, 'Renamed Title', '2026-01-01', '2026-01-01', 1, null),
                ('durable://2', 's2', ?, ?, 'Archived Top', '2026-01-01', '2026-01-01', 2, '2026-01-02')`,
        ws,
        ws,
        ws,
        ws
      )
      const rpc = createRpcDispatcher({
        methods: new Map(
          buildSearchRpcMethods({
            searchIndex: index,
            isAuthorizedConversation: (id) => id === 1,
          })
        ),
        isControlEnabled: () => true,
        resolveDeviceRole: async () => 'owner',
      })
      // Uncanonicalized symlink path + strict schema + archived pre-LIMIT exclusion.
      expect(
        (
          await rpc.dispatch(
            'sessions.searchFts',
            { query: 'echo_word', extra: 1 },
            { deviceId: 1 }
          )
        ).status
      ).toBe(400)
      const res = await rpc.dispatch(
        'sessions.searchFts',
        { query: 'echo_word', workspacePath: symlinkWs, limit: 1 },
        { deviceId: 1 }
      )
      expect(res.status).toBe(200)
      const body = res.body as {
        ok: true
        data: { hits: Array<{ conversationId: number; title: string }> }
      }
      expect(body.data.hits).toHaveLength(1)
      expect(body.data.hits[0].conversationId).toBe(1)
      expect(body.data.hits[0].title).toBe('Renamed Title')

      // readEntries skips consecutive non-text rows even when limit=1.
      const read = await index.readEntries({ conversationId: 3, limit: 1 })
      expect(read).toEqual([{ entryId: 5, role: 'user', text: 'after_skips' }])

      // !piExists purge deletes FTS rows before removing sessions rows.
      await db.run(
        "update sessions set deleted_at = '2026-01-03' where durable_conversation_id = 1"
      )
      await purgeDeletedDurableConversations(db)
      const left = await db.all<{ conversation_id: number }>(
        'select conversation_id from session_search_fts where conversation_id = 1'
      )
      expect(left).toEqual([])
    } finally {
      await db.close()
    }
  })

  it('passes workspaceRoot to searchSessionsFts and preserves the highest-ranked snippet per session', async () => {
    const searchSessionsFts = vi.fn(async () => [
      {
        conversationId: 7,
        entryId: 2,
        workspacePath: '/repo-root',
        role: 'assistant',
        title: 'Main',
        snippet: 'BEST_SNIPPET',
      },
      {
        conversationId: 7,
        entryId: 1,
        workspacePath: '/repo-root',
        role: 'user',
        title: 'Main',
        snippet: 'WORSE_SNIPPET',
      },
    ])
    vi.stubGlobal('openpi', {
      fff: { fileSearch: vi.fn(async () => []) },
      searchSessionsFts,
    })
    const sessions: SessionListItem[] = [
      {
        path: 'durable://7',
        id: 'durable-7',
        cwd: '/repo-root',
        workspacePath: '/repo-root',
        workspaceName: 'repo-root',
        title: 'Main',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
        messageCount: 2,
        firstMessage: 'hi',
        parentSessionPath: null,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        cost: 0,
        entryCount: 2,
        branchCount: 1,
        lastModel: '',
        active: true,
      },
    ]
    const { getByPlaceholderText, findByText, queryByText } = render(() => (
      <CommandPalette
        cwd="/repo-root/.worktrees/feat"
        workspaceRoot="/repo-root"
        commands={[]}
        sessions={sessions}
        onClose={vi.fn()}
        onOpenFile={vi.fn()}
        onOpenSession={vi.fn()}
      />
    ))
    fireEvent.input(getByPlaceholderText('Search files, commands, and sessions'), {
      target: { value: 'needle' },
    })
    await waitFor(() =>
      expect(searchSessionsFts).toHaveBeenCalledWith({
        query: 'needle',
        workspacePath: '/repo-root',
        limit: 8,
      })
    )
    expect(await findByText('BEST_SNIPPET')).toBeTruthy()
    expect(queryByText('WORSE_SNIPPET')).toBeNull()
  })

  it('deduplicates chatty conversations pre-LIMIT and denies cross-workspace session_read', async () => {
    const dir = makeTempDir('coca-fts-sec-')
    const wsA = path.join(dir, 'wsA')
    const wsB = path.join(dir, 'wsB')
    fs.mkdirSync(wsA, { recursive: true })
    fs.mkdirSync(wsB, { recursive: true })
    const db = await openNodeSqliteDatabase(path.join(dir, 'coca.sqlite'))
    try {
      await runMigrations(db)
      await db.exec(
        'create table pi_entries (id integer primary key, conversation_id integer not null, record text not null)'
      )
      await db.run(
        'insert into workspaces(path, display_name) values (?, ?), (?, ?)',
        wsA,
        'wsA',
        wsB,
        'wsB'
      )
      await db.run(
        `insert into sessions(path, session_id, cwd, workspace_path, title, created_at, updated_at, durable_conversation_id)
           values ('durable://1', 's1', ?, ?, 'Chatty', '2026-01-01', '2026-01-01', 1),
                  ('durable://2', 's2', ?, ?, 'Second', '2026-01-01', '2026-01-01', 2),
                  ('durable://3', 's3', ?, ?, 'OtherWs', '2026-01-01', '2026-01-01', 3)`,
        wsA,
        wsA,
        wsA,
        wsA,
        wsB,
        wsB
      )
      for (let i = 1; i <= 4; i += 1) {
        await db.run(
          'insert into pi_entries(id, conversation_id, record) values (?, 1, ?)',
          i,
          JSON.stringify({
            kind: 'pi.user',
            model: [{ role: 'user', content: 'dedup_term dedup_term' }],
          })
        )
      }
      await db.run(
        'insert into pi_entries(id, conversation_id, record) values (5, 2, ?), (6, 3, ?)',
        JSON.stringify({ kind: 'pi.user', model: [{ role: 'user', content: 'dedup_term' }] }),
        JSON.stringify({ kind: 'pi.user', model: [{ role: 'user', content: 'secret_other_ws' }] })
      )
      const index = createSessionSearchIndex(db)
      const hits = await index.search({ query: 'dedup_term', workspacePath: wsA, limit: 2 })
      expect(hits.map((h) => h.conversationId).sort((a, b) => a - b)).toEqual([1, 2])

      const wsByConv = new Map<number, string>([
        [1, wsA],
        [2, wsA],
        [3, wsB],
      ])
      const ext = createCocaSearchExtension({
        searchIndex: index,
        getWorkspacePath: (id) => wsByConv.get(id) ?? null,
        isAuthorizedConversation: (id) => wsByConv.has(id),
      })
      const readTool = ext.tools?.find((t) => t.name === 'session_read')
      const searchTool = ext.tools?.find((t) => t.name === 'session_search')
      expect(JSON.stringify(searchTool?.parameters)).not.toContain('"all"')
      const fakeApi = { conversationId: 1 } as never
      // SAFETY: `readTool` was matched strictly by `name === 'session_read'`.
      const readExec = readTool?.execute as unknown as (
        args: { conversationId?: number; startEntryId?: number; limit?: number },
        api: typeof fakeApi,
        ctx: typeof BACKGROUND_CONTEXT
      ) => Promise<{ isError?: boolean; output: unknown }>
      const denied = await readExec({ conversationId: 3, limit: 5 }, fakeApi, BACKGROUND_CONTEXT)
      expect(denied.isError).toBe(true)
      expect(JSON.stringify(denied.output)).not.toContain('secret_other_ws')
      const allowed = await readExec({ conversationId: 2, limit: 5 }, fakeApi, BACKGROUND_CONTEXT)
      expect(allowed.isError).toBeFalsy()
      expect(JSON.stringify(allowed.output)).toContain('dedup_term')
    } finally {
      await db.close()
    }
  })
})
