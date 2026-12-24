// @vitest-environment jsdom
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { createRegistry, defineExtension } from '@earendil-works/pi-durable'
import { fireEvent, render } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMcpIsolationReconciler } from '../server/pi/durable/multiHarnessMcp'
import {
  COCA_SEARCH_EXTENSION,
  createCocaSearchExtension,
} from '../server/pi/durable/sessionSearch'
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

describe('coca.search Greptile hardening', () => {
  it('blocks unauthorized/subagent callers in session_search and session_read, and reports scan truncation', async () => {
    const dir = makeTempDir('coca-fts-hard-')
    const ws = path.join(dir, 'ws')
    fs.mkdirSync(ws, { recursive: true })
    const db = await openNodeSqliteDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      await runMigrations(db)
      await db.exec(
        'create table pi_entries (id integer primary key, conversation_id integer not null, record text not null)'
      )
      await db.run('insert into workspaces(path, display_name) values (?, ?)', ws, 'ws')
      await db.run(
        `insert into sessions(path, session_id, cwd, workspace_path, title, created_at, updated_at, durable_conversation_id)
         values ('durable://1', 's1', ?, ?, 'Main', '2026-01-01', '2026-01-01', 1)`,
        ws,
        ws
      )
      // 105 consecutive non-text rows followed by a readable entry at id=106.
      for (let i = 1; i <= 105; i += 1) {
        await db.run(
          'insert into pi_entries(id, conversation_id, record) values (?, 1, ?)',
          i,
          JSON.stringify({
            kind: 'pi.toolResult',
            model: [{ role: 'toolResult', content: 'skip' }],
          })
        )
      }
      await db.run(
        'insert into pi_entries(id, conversation_id, record) values (106, 1, ?)',
        JSON.stringify({ kind: 'pi.user', model: [{ role: 'user', content: 'found_after_105' }] })
      )

      const index = createSessionSearchIndex(db)
      const ext = createCocaSearchExtension({
        searchIndex: index,
        getWorkspacePath: (id) => (id === 1 ? ws : null),
        // Conversation 2 represents a subagent caller (unauthorized for search/read).
        isAuthorizedConversation: (id) => id === 1,
      })
      expect(ext.name).toBe(COCA_SEARCH_EXTENSION)
      const searchTool = ext.tools?.find((t) => t.name === 'session_search')
      const readTool = ext.tools?.find((t) => t.name === 'session_read')
      // SAFETY: tools matched strictly by exact names above.
      const runSearch = searchTool?.execute as unknown as (
        args: { query: string; scope?: 'conversation' | 'workspace'; limit?: number },
        api: { conversationId: number },
        ctx: typeof BACKGROUND_CONTEXT
      ) => Promise<{ isError?: boolean; output: Array<{ text: string }> }>
      const runRead = readTool?.execute as unknown as (
        args: { conversationId?: number; startEntryId?: number; limit?: number },
        api: { conversationId: number },
        ctx: typeof BACKGROUND_CONTEXT
      ) => Promise<{
        isError?: boolean
        output: Array<{ text: string }>
        details?: { truncated?: boolean; nextStartEntryId?: number | null }
      }>

      const subSearch = await runSearch(
        { query: 'found_after_105', scope: 'workspace' },
        { conversationId: 2 },
        BACKGROUND_CONTEXT
      )
      expect(subSearch.isError).toBe(true)
      const subRead = await runRead(
        { conversationId: 1 },
        { conversationId: 2 },
        BACKGROUND_CONTEXT
      )
      expect(subRead.isError).toBe(true)
      expect(subRead.output[0]?.text).not.toContain('found_after_105')

      const firstPage = await runRead(
        { conversationId: 1, startEntryId: 1, limit: 10 },
        { conversationId: 1 },
        BACKGROUND_CONTEXT
      )
      expect(firstPage.isError).toBeFalsy()
      expect(firstPage.details?.truncated).toBe(true)
      expect(firstPage.details?.nextStartEntryId).toBe(101)
      expect(firstPage.output[0]?.text).toContain('startEntryId=101')

      const secondPage = await runRead(
        { conversationId: 1, startEntryId: 101, limit: 10 },
        { conversationId: 1 },
        BACKGROUND_CONTEXT
      )
      expect(secondPage.details?.truncated).toBe(false)
      expect(secondPage.output[0]?.text).toContain('found_after_105')
    } finally {
      await db.close()
    }
  })

  it('keeps and opens FTS hits absent from sidebar-filtered props.sessions', async () => {
    vi.stubGlobal('openpi', {
      fff: { fileSearch: vi.fn(async () => []) },
      searchSessionsFts: vi.fn(async () => [
        {
          conversationId: 99,
          entryId: 4,
          workspacePath: '/repo-old',
          role: 'assistant',
          title: 'Old Active Session',
          snippet: 'OLDER_HIT_SNIPPET',
        },
      ]),
    })
    let opened: SessionListItem | null = null
    const { getByPlaceholderText, findByText } = render(() => (
      <CommandPalette
        cwd="/repo-old"
        workspaceRoot="/repo-old"
        commands={[]}
        sessions={[]}
        onClose={vi.fn()}
        onOpenFile={vi.fn()}
        onOpenSession={(s) => {
          opened = s
        }}
      />
    ))
    fireEvent.input(getByPlaceholderText('Search files, commands, and sessions'), {
      target: { value: 'older' },
    })
    const hitEl = await findByText('OLDER_HIT_SNIPPET')
    fireEvent.click(hitEl)
    expect(opened).toMatchObject({ path: 'durable://99', title: 'Old Active Session' })
  })

  it('excludes coca.search from child conversations and accurately flags exact page boundaries', async () => {
    const registry = createRegistry()
    registry.install(defineExtension({ name: COCA_SEARCH_EXTENSION }))
    const iso = createMcpIsolationReconciler({
      registry,
      foreignMcpExtensionsFor: () => [],
      ctx: BACKGROUND_CONTEXT,
    })
    expect(iso.foreignExtensions('/ws', true).map((e) => e.name)).toContain(COCA_SEARCH_EXTENSION)
    expect(iso.foreignExtensions('/ws', false)).toEqual([])

    const dir = makeTempDir('coca-fts-bound-')
    const db = await openNodeSqliteDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      await runMigrations(db)
      await db.exec(
        'create table pi_entries (id integer primary key, conversation_id integer not null, record text not null)'
      )
      for (let i = 1; i <= 20; i += 1) {
        await db.run(
          'insert into pi_entries(id, conversation_id, record) values (?, 1, ?)',
          i,
          JSON.stringify({ kind: 'pi.user', model: [{ role: 'user', content: `msg ${i}` }] })
        )
      }
      const index = createSessionSearchIndex(db)
      // Exact end of history (20 rows, pageSize=20, limit=20) -> NOT truncated.
      const exact = await index.readEntriesPage({ conversationId: 1, startEntryId: 1, limit: 20 })
      expect(exact.entries).toHaveLength(20)
      expect(exact.truncated).toBe(false)
      expect(exact.nextStartEntryId).toBeNull()

      // 21st row exists -> truncated with nextStartEntryId=21.
      await db.run(
        'insert into pi_entries(id, conversation_id, record) values (21, 1, ?)',
        JSON.stringify({ kind: 'pi.user', model: [{ role: 'user', content: 'msg 21' }] })
      )
      const more = await index.readEntriesPage({ conversationId: 1, startEntryId: 1, limit: 20 })
      expect(more.entries).toHaveLength(20)
      expect(more.truncated).toBe(true)
      expect(more.nextStartEntryId).toBe(21)
    } finally {
      await db.close()
    }
  })
})
