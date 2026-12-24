import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  captureAgentReviewEvent,
  clearAgentReviewChanges,
  keepAgentReviewChange,
  keepAgentReviewHunk,
  revertAgentReviewChange,
} from '../server/services/agentReview'
import {
  detachAgentReviewStore,
  flushAgentReviewPersistence,
  INLINE_PAYLOAD_MAX_BYTES,
  initAgentReviewStore,
  MAX_BLOB_FILE_BYTES,
  REVIEW_BLOBS_DIRNAME,
} from '../server/services/agentReviewPersist'
import { getAgentReviewSummary, nextChangeId, putChange } from '../server/services/agentReviewStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'

let activeDb: UnifiedDatabase | null = null
const tempDirs: string[] = []

afterEach(async () => {
  await detachAgentReviewStore()
  await activeDb?.close()
  activeDb = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

function makeDirs() {
  const dataDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1b-data-')))
  const ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1b-ws-')))
  tempDirs.push(dataDir, ws)
  return { dataDir, ws, dbPath: path.join(dataDir, 'coca.sqlite') }
}

describe('PR 1b agent_review_changes SQLite persistence and blob spill', () => {
  it('persists inline changes across restart and supports hunk/revert actions after hydrate', async () => {
    const { dataDir, ws, dbPath } = makeDirs()
    activeDb = await openUnifiedDatabase(dbPath)
    await initAgentReviewStore({ db: activeDb.db, dataDir })

    const file = path.join(ws, 'app.ts')
    const before = 'alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\neta\n'
    const after = 'alpha\nBETA\ngamma\ndelta\nepsilon\nZETA\neta\n'
    fs.writeFileSync(file, before, 'utf8')
    captureAgentReviewEvent(
      ws,
      {
        type: 'tool_execution_start',
        toolCallId: 'c1',
        toolName: 'edit',
        args: { path: 'app.ts' },
      },
      'durable://7'
    )
    fs.writeFileSync(file, after, 'utf8')
    captureAgentReviewEvent(
      ws,
      { type: 'tool_execution_end', toolCallId: 'c1', toolName: 'edit' },
      'durable://7'
    )

    await flushAgentReviewPersistence()
    await detachAgentReviewStore()
    expect(getAgentReviewSummary(ws, 'durable://7').changes).toHaveLength(0)
    await activeDb.close()

    // Reopen and hydrate: SQLite rows must NOT have been deleted on detach.
    activeDb = await openUnifiedDatabase(dbPath)
    await initAgentReviewStore({ db: activeDb.db, dataDir })
    const [restored] = getAgentReviewSummary(ws, 'durable://7').changes
    expect(restored?.status).toBe('modified')
    expect(restored?.hunks).toHaveLength(2)
    expect(restored?.beforeContent).toBe(before)
    expect(restored?.afterContent).toBe(after)

    keepAgentReviewHunk(restored.id, 0)
    await flushAgentReviewPersistence()
    const [afterKeep] = getAgentReviewSummary(ws, 'durable://7').changes
    expect(afterKeep?.hunks).toHaveLength(1)

    revertAgentReviewChange(afterKeep.id)
    await flushAgentReviewPersistence()
    expect(getAgentReviewSummary(ws, 'durable://7').changes).toHaveLength(0)
    const rowCount = await activeDb.db.get<{ n: number }>(
      'select count(*) as n from agent_review_changes'
    )
    expect(rowCount?.n).toBe(0)
  })

  it('spills payloads over 64 KiB to 0600 blobs, shrinks inline cleanly, and unlinks on remove', async () => {
    const { dataDir, ws, dbPath } = makeDirs()
    activeDb = await openUnifiedDatabase(dbPath)
    await initAgentReviewStore({ db: activeDb.db, dataDir })
    const mk = (id: string, beforeContent: string, afterContent: string, truncated = true) => ({
      id,
      cwd: ws,
      sessionKey: 'durable://9',
      path: 'big.txt',
      toolCallId: 't1',
      toolName: 'edit',
      status: 'modified' as const,
      createdAt: Date.now(),
      diff: '',
      beforeContent,
      afterContent,
      totalAdded: 1,
      totalRemoved: 1,
      truncated,
      hunks: [],
    })
    const bigBefore = 'a'.repeat(INLINE_PAYLOAD_MAX_BYTES + 1024)
    const bigAfter = 'b'.repeat(INLINE_PAYLOAD_MAX_BYTES + 1024)
    const id = 'big-change-1'
    putChange(mk(id, bigBefore, bigAfter))
    await flushAgentReviewPersistence()
    const row = await activeDb.db.get<{
      inline_payload_json: string | null
      blob_name: string | null
    }>('select inline_payload_json, blob_name from agent_review_changes where id = ?', id)
    expect(row?.inline_payload_json).toBeNull()
    const blobName = row?.blob_name ?? ''
    expect(blobName).toMatch(/^[a-f0-9]{32}\.json$/)
    const blobPath = path.join(dataDir, REVIEW_BLOBS_DIRNAME, blobName)
    expect(fs.existsSync(blobPath)).toBe(true)
    if (process.platform !== 'win32') expect(fs.statSync(blobPath).mode & 0o777).toBe(0o600)

    const idBeforeRestart = nextChangeId()
    await detachAgentReviewStore()
    await activeDb.close()
    activeDb = await openUnifiedDatabase(dbPath)
    await initAgentReviewStore({ db: activeDb.db, dataDir })
    expect(nextChangeId()).not.toBe(idBeforeRestart)
    expect(getAgentReviewSummary(ws, 'durable://9').changes[0]?.beforeContent).toBe(bigBefore)

    putChange(mk(id, bigBefore, `${bigAfter}!`))
    await flushAgentReviewPersistence()
    const updatedRow = await activeDb.db.get<{ blob_name: string | null }>(
      'select blob_name from agent_review_changes where id = ?',
      id
    )
    expect(updatedRow?.blob_name).toMatch(/^[a-f0-9]{32}\.json$/)
    expect(updatedRow?.blob_name).not.toBe(blobName)
    expect(fs.existsSync(blobPath)).toBe(false)
    const updatedBlobPath = path.join(dataDir, REVIEW_BLOBS_DIRNAME, updatedRow?.blob_name ?? '')
    expect(fs.existsSync(updatedBlobPath)).toBe(true)

    putChange(mk(id, 'small-a', 'small-b', false))
    await flushAgentReviewPersistence()
    expect(fs.existsSync(updatedBlobPath)).toBe(false)

    putChange(mk('huge-skip', 'x'.repeat(MAX_BLOB_FILE_BYTES + 100), 'y'))
    await flushAgentReviewPersistence()
    expect(
      await activeDb.db.get('select id from agent_review_changes where id = ?', 'huge-skip')
    ).toBeUndefined()

    putChange(mk(id, bigBefore, bigAfter))
    await flushAgentReviewPersistence()
    const finalRow = await activeDb.db.get<{ blob_name: string | null }>(
      'select blob_name from agent_review_changes where id = ?',
      id
    )
    const finalBlobPath = path.join(dataDir, REVIEW_BLOBS_DIRNAME, finalRow?.blob_name ?? '')
    expect(fs.existsSync(finalBlobPath)).toBe(true)
    keepAgentReviewChange(id)
    await flushAgentReviewPersistence()
    expect(fs.existsSync(finalBlobPath)).toBe(false)
    clearAgentReviewChanges(ws, 'durable://9')
  })

  it('sweeps orphaned blobs, refuses symlinked blobs, and drops corrupt rows without crashing', async () => {
    const { dataDir, ws, dbPath } = makeDirs()
    const blobDir = path.join(dataDir, REVIEW_BLOBS_DIRNAME)
    fs.mkdirSync(blobDir, { recursive: true, mode: 0o700 })
    const orphanPath = path.join(blobDir, 'deadbeefdeadbeefdeadbeefdeadbeef.json')
    fs.writeFileSync(orphanPath, '{}', 'utf8')
    const outsideSecret = path.join(ws, 'secret.json')
    fs.writeFileSync(
      outsideSecret,
      JSON.stringify({ beforeContent: 'SECRET', afterContent: 'X' }),
      'utf8'
    )
    const symName = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json'
    fs.symlinkSync(outsideSecret, path.join(blobDir, symName))

    activeDb = await openUnifiedDatabase(dbPath)
    await activeDb.db.run(
      `insert into agent_review_changes (
         id, cwd, session_key, path, tool_call_id, tool_name, status,
         created_at, total_added, total_removed, truncated, inline_payload_json, blob_name
       ) values (?, ?, '', 'a.txt', 't1', 'edit', 'modified', 1, 1, 1, 0, null, ?)`,
      'sym-row',
      ws,
      symName
    )
    await activeDb.db.run(
      `insert into agent_review_changes (
         id, cwd, session_key, path, tool_call_id, tool_name, status,
         created_at, total_added, total_removed, truncated, inline_payload_json, blob_name
       ) values (?, ?, '', 'b.txt', 't2', 'edit', 'modified', 2, 1, 1, 0, '{bad', null)`,
      'corrupt-row',
      ws
    )

    const warns: string[] = []
    await initAgentReviewStore({
      db: activeDb.db,
      dataDir,
      log: (lvl, text) => lvl === 'warn' && warns.push(text),
    })
    expect(getAgentReviewSummary(ws).changes).toHaveLength(0)
    expect(fs.existsSync(orphanPath)).toBe(false)
    expect(warns.length).toBeGreaterThanOrEqual(2)
    const remaining = await activeDb.db.get<{ n: number }>(
      'select count(*) as n from agent_review_changes'
    )
    expect(remaining?.n).toBe(0)

    // Clearing a deleted session purges pending tool snapshots so late tool_end cannot resurrect it.
    const note = path.join(ws, 'late.txt')
    fs.writeFileSync(note, 'before\n', 'utf8')
    captureAgentReviewEvent(
      ws,
      {
        type: 'tool_execution_start',
        toolCallId: 'late-1',
        toolName: 'edit',
        args: { path: 'late.txt' },
      },
      'durable://77'
    )
    clearAgentReviewChanges(undefined, 'durable://77')
    fs.writeFileSync(note, 'after\n', 'utf8')
    captureAgentReviewEvent(
      ws,
      { type: 'tool_execution_end', toolCallId: 'late-1', toolName: 'edit' },
      'durable://77'
    )
    expect(getAgentReviewSummary(ws, 'durable://77').changes).toHaveLength(0)
  })

  it('removes legacy Electron bridge and openpi:review-seen:v1 key from source', () => {
    const storeSrc = fs.readFileSync(path.resolve('server/services/agentReviewStore.ts'), 'utf8')
    expect(storeSrc).not.toContain('AgentReviewWindowLike')
    expect(storeSrc).not.toContain('setAgentReviewWindow')
    const storageSrc = fs.readFileSync(path.resolve('src/lib/reviewSeenStorage.ts'), 'utf8')
    expect(storageSrc).not.toContain('openpi:review-seen:v1')
    expect(storageSrc).not.toContain('localStorage')
  })
})
