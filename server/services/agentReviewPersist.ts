import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import {
  clearMemoryChanges,
  describeContent,
  hydrateChange,
  setAgentReviewPersistence,
  type StoredChange,
} from './agentReviewStore'

export const INLINE_PAYLOAD_MAX_BYTES = 64 * 1024
export const MAX_BLOB_FILE_BYTES = 4 * 1024 * 1024
export const REVIEW_BLOBS_DIRNAME = 'review-blobs'
const SAFE_BLOB_NAME_RE = /^[a-f0-9]{32}\.json$/

const payloadSchema = z
  .object({
    beforeContent: z.string().nullable(),
    afterContent: z.string().nullable(),
  })
  .strict()

type ReviewPayload = z.infer<typeof payloadSchema>

interface PersistedRow {
  id: string
  cwd: string
  session_key: string
  path: string
  tool_call_id: string
  tool_name: string
  status: string
  created_at: number
  total_added: number
  total_removed: number
  truncated: number
  inline_payload_json: string | null
  blob_name: string | null
}

interface ActivePersistState {
  readonly db: SqliteDatabase
  readonly blobDir: string
  readonly blobById: Map<string, string>
  readonly log?: (level: 'info' | 'warn' | 'error', text: string) => void
}

let writeQueue: Promise<void> = Promise.resolve()

function newBlobName(): string {
  return `${randomBytes(16).toString('hex')}.json`
}

function ensureSafeBlobDir(dataDir: string): string {
  const dir = path.join(path.resolve(dataDir), REVIEW_BLOBS_DIRNAME)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(dir)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Refusing non-directory review blob path: ${dir}`)
  }
  if (process.platform !== 'win32') fs.chmodSync(dir, 0o700)
  return dir
}

function closeFdQuietly(fd: number): void {
  if (fd === -1) return
  try {
    fs.closeSync(fd)
  } catch {
    // Ignore close failure.
  }
}

function writeBlobAtomic(blobDir: string, blobName: string, json: string): void {
  if (!SAFE_BLOB_NAME_RE.test(blobName)) throw new Error('Invalid review blob name')
  const target = path.join(blobDir, blobName)
  const tmp = path.join(blobDir, `${blobName}.${randomBytes(6).toString('hex')}.tmp`)
  let fd = -1
  try {
    fd = fs.openSync(
      tmp,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        (fs.constants.O_NOFOLLOW ?? 0),
      0o600
    )
    const buf = Buffer.from(json, 'utf8')
    let written = 0
    while (written < buf.length) {
      written += fs.writeSync(fd, buf, written, buf.length - written)
    }
    fs.closeSync(fd)
    fd = -1
    fs.renameSync(tmp, target)
  } catch (err) {
    closeFdQuietly(fd)
    try {
      fs.unlinkSync(tmp)
    } catch {
      // Temp file may not exist.
    }
    throw err
  }
}

function parsePayloadJson(raw: string | null): ReviewPayload | null {
  if (!raw) return null
  try {
    const parsed = payloadSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function readBlobSafe(blobDir: string, blobName: string): ReviewPayload | null {
  if (!SAFE_BLOB_NAME_RE.test(blobName)) return null
  const fullPath = path.join(blobDir, blobName)
  let fd = -1
  try {
    const preStat = fs.lstatSync(fullPath)
    if (preStat.isSymbolicLink() || !preStat.isFile()) return null
    fd = fs.openSync(fullPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > MAX_BLOB_FILE_BYTES) return null
    return parsePayloadJson(fs.readFileSync(fd, 'utf8'))
  } catch {
    return null
  } finally {
    closeFdQuietly(fd)
  }
}

function unlinkBlobSafe(blobDir: string, blobName: string): void {
  if (!SAFE_BLOB_NAME_RE.test(blobName)) return
  const fullPath = path.join(blobDir, blobName)
  try {
    const stat = fs.lstatSync(fullPath)
    if (stat.isSymbolicLink() || !stat.isFile()) return
    fs.unlinkSync(fullPath)
  } catch {
    // Missing or unreadable blob is ignored.
  }
}

function sweepOrphanBlobs(blobDir: string, liveBlobs: ReadonlySet<string>): void {
  for (const entry of fs.readdirSync(blobDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isFile() || liveBlobs.has(entry.name)) continue
    try {
      fs.unlinkSync(path.join(blobDir, entry.name))
    } catch {
      // Best-effort sweep.
    }
  }
}

function enqueue(state: ActivePersistState, task: () => Promise<void>): void {
  writeQueue = writeQueue.then(task).catch((err) => {
    const msg = err instanceof Error ? err.message : String(err)
    state.log?.('warn', `[coca:review] persistence write failed: ${msg}`)
  })
}

function persistPut(state: ActivePersistState, change: StoredChange): void {
  const snapshot = {
    id: change.id,
    cwd: change.cwd,
    sessionKey: change.sessionKey ?? '',
    path: change.path,
    toolCallId: change.toolCallId,
    toolName: change.toolName,
    status: change.status,
    createdAt: change.createdAt,
    totalAdded: change.totalAdded,
    totalRemoved: change.totalRemoved,
    truncated: change.truncated ? 1 : 0,
    payloadJson: JSON.stringify({
      beforeContent: change.beforeContent,
      afterContent: change.afterContent,
    }),
  }
  enqueue(state, async () => {
    const byteLen = Buffer.byteLength(snapshot.payloadJson, 'utf8')
    if (byteLen > MAX_BLOB_FILE_BYTES) {
      state.log?.(
        'warn',
        `[coca:review] skipping persistence for oversized review row ${snapshot.id}`
      )
      return
    }
    const blobName = byteLen > INLINE_PAYLOAD_MAX_BYTES ? newBlobName() : null
    if (blobName) writeBlobAtomic(state.blobDir, blobName, snapshot.payloadJson)
    try {
      await state.db.run(
        `insert into agent_review_changes (
           id, cwd, session_key, path, tool_call_id, tool_name, status,
           created_at, total_added, total_removed, truncated, inline_payload_json, blob_name
         ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do update set
           cwd = excluded.cwd, session_key = excluded.session_key, path = excluded.path,
           tool_call_id = excluded.tool_call_id, tool_name = excluded.tool_name,
           status = excluded.status, created_at = excluded.created_at,
           total_added = excluded.total_added, total_removed = excluded.total_removed,
           truncated = excluded.truncated, inline_payload_json = excluded.inline_payload_json,
           blob_name = excluded.blob_name`,
        snapshot.id,
        snapshot.cwd,
        snapshot.sessionKey,
        snapshot.path,
        snapshot.toolCallId,
        snapshot.toolName,
        snapshot.status,
        snapshot.createdAt,
        snapshot.totalAdded,
        snapshot.totalRemoved,
        snapshot.truncated,
        blobName ? null : snapshot.payloadJson,
        blobName
      )
    } catch (err) {
      if (blobName) unlinkBlobSafe(state.blobDir, blobName)
      throw err
    }
    const previousBlob = state.blobById.get(snapshot.id)
    if (blobName) state.blobById.set(snapshot.id, blobName)
    else state.blobById.delete(snapshot.id)
    if (previousBlob && previousBlob !== blobName) unlinkBlobSafe(state.blobDir, previousBlob)
  })
}

function persistRemove(state: ActivePersistState, id: string): void {
  enqueue(state, async () => {
    await state.db.run('delete from agent_review_changes where id = ?', id)
    const previousBlob = state.blobById.get(id)
    state.blobById.delete(id)
    if (previousBlob) unlinkBlobSafe(state.blobDir, previousBlob)
  })
}

export async function initAgentReviewStore(options: {
  readonly db: SqliteDatabase
  readonly dataDir: string
  readonly log?: (level: 'info' | 'warn' | 'error', text: string) => void
}): Promise<void> {
  await detachAgentReviewStore()
  const blobDir = ensureSafeBlobDir(options.dataDir)
  const rows = await options.db.all<PersistedRow>(
    'select * from agent_review_changes order by created_at asc'
  )
  const blobById = new Map<string, string>()
  const liveBlobs = new Set<string>()
  for (const row of rows) {
    const payload = row.blob_name
      ? readBlobSafe(blobDir, row.blob_name)
      : parsePayloadJson(row.inline_payload_json)
    if (!payload) {
      options.log?.('warn', `[coca:review] dropping unreadable review row ${row.id}`)
      await options.db.run('delete from agent_review_changes where id = ?', row.id)
      continue
    }
    if (row.blob_name) {
      blobById.set(row.id, row.blob_name)
      liveBlobs.add(row.blob_name)
    }
    hydrateChange({
      id: row.id,
      cwd: row.cwd,
      sessionKey: row.session_key || null,
      path: row.path,
      toolCallId: row.tool_call_id,
      toolName: row.tool_name,
      createdAt: row.created_at,
      beforeContent: payload.beforeContent,
      afterContent: payload.afterContent,
      ...describeContent(row.path, payload.beforeContent, payload.afterContent),
    })
  }
  sweepOrphanBlobs(blobDir, liveBlobs)
  const state: ActivePersistState = { db: options.db, blobDir, blobById, log: options.log }
  setAgentReviewPersistence({
    onPut: (change) => persistPut(state, change),
    onRemove: (id) => persistRemove(state, id),
  })
}

export function flushAgentReviewPersistence(): Promise<void> {
  return writeQueue
}

export async function detachAgentReviewStore(): Promise<void> {
  setAgentReviewPersistence(null)
  await writeQueue
  clearMemoryChanges()
}
