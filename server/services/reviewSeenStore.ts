import type { SqliteDatabase, SqliteExecutor } from '@earendil-works/chord/sqlite'

export const REVIEW_SEEN_MAX_BUCKETS = 32
export const REVIEW_SEEN_MAX_PATHS_PER_BUCKET = 500
const REVIEW_SEEN_REVISION_PREF_KEY = 'durable.review_seen_revision'

export type ReviewSeenSource = 'git' | 'last-turn'

export interface ReviewSeenEntryInput {
  readonly path: string
  readonly baseSig: string
  readonly diffHash: string | null
}

export interface ReviewSeenBucketSnapshot {
  readonly cwd: string
  readonly source: ReviewSeenSource
  readonly entries: ReadonlyArray<ReviewSeenEntryInput>
  readonly revision: number
}

export interface ReviewSeenMarkResult {
  readonly snapshot: ReviewSeenBucketSnapshot
  readonly evicted: ReadonlyArray<ReviewSeenBucketSnapshot>
}

export interface ReviewSeenStore {
  list(cwd: string, source?: ReviewSeenSource): Promise<ReviewSeenBucketSnapshot[]>
  mark(
    cwd: string,
    source: ReviewSeenSource,
    entries: ReadonlyArray<ReviewSeenEntryInput>,
    now?: number
  ): Promise<ReviewSeenBucketSnapshot>
  markWithEvictions(
    cwd: string,
    source: ReviewSeenSource,
    entries: ReadonlyArray<ReviewSeenEntryInput>,
    now?: number
  ): Promise<ReviewSeenMarkResult>
  unmark(cwd: string, source: ReviewSeenSource, filePath: string): Promise<ReviewSeenBucketSnapshot>
  clear(cwd: string, source?: ReviewSeenSource): Promise<ReviewSeenBucketSnapshot[]>
}

interface ReviewSeenRow {
  path: string
  base_sig: string
  diff_hash: string | null
}

interface BucketRow {
  cwd: string
  source: string
  max_ts: number
}

async function readBucket(
  exec: SqliteExecutor,
  cwd: string,
  source: ReviewSeenSource,
  revision: number
): Promise<ReviewSeenBucketSnapshot> {
  const rows = await exec.all<ReviewSeenRow>(
    `select path, base_sig, diff_hash
     from review_seen_state
     where cwd = ? and source = ?
     order by updated_at asc, path asc`,
    cwd,
    source
  )
  return {
    cwd,
    source,
    entries: rows.map((row) => ({
      path: row.path,
      baseSig: row.base_sig,
      diffHash: row.diff_hash ?? null,
    })),
    revision,
  }
}

function parseRevision(raw: string | undefined): number {
  if (!raw) return 0
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0
}

async function readRevision(exec: SqliteExecutor): Promise<number> {
  const pref = await exec.get<{ value: string }>(
    'select value from prefs where key = ?',
    REVIEW_SEEN_REVISION_PREF_KEY
  )
  const row = await exec.get<{ max_ts: number }>(
    'select coalesce(max(updated_at), 0) as max_ts from review_seen_state'
  )
  return Math.max(parseRevision(pref?.value), Number(row?.max_ts ?? 0))
}

async function writeRevision(exec: SqliteExecutor, revision: number): Promise<void> {
  await exec.run(
    `insert into prefs (key, value) values (?, ?)
     on conflict(key) do update set value = excluded.value`,
    REVIEW_SEEN_REVISION_PREF_KEY,
    String(revision)
  )
}

async function bumpRevision(exec: SqliteExecutor, nowMs: number): Promise<number> {
  const cur = await readRevision(exec)
  const next = Math.max(cur + 1, nowMs * 1_000)
  await writeRevision(exec, next)
  return next
}

export function createReviewSeenStore(db: SqliteDatabase): ReviewSeenStore {
  const markWithEvictions = (
    cwd: string,
    source: ReviewSeenSource,
    entries: ReadonlyArray<ReviewSeenEntryInput>,
    now = Date.now()
  ): Promise<ReviewSeenMarkResult> =>
    db.transaction(async (tx) => {
      let rev = await readRevision(tx)
      for (const entry of entries) {
        rev = Math.max(rev + 1, now * 1_000)
        await tx.run(
          `insert into review_seen_state (cwd, source, path, base_sig, diff_hash, updated_at)
           values (?, ?, ?, ?, ?, ?)
           on conflict(cwd, source, path) do update set
             base_sig = excluded.base_sig,
             diff_hash = excluded.diff_hash,
             updated_at = excluded.updated_at`,
          cwd,
          source,
          entry.path,
          entry.baseSig,
          entry.diffHash,
          rev
        )
      }
      if (entries.length > 0) await writeRevision(tx, rev)
      await tx.run(
        `delete from review_seen_state
         where cwd = ? and source = ? and path not in (
           select path from review_seen_state
           where cwd = ? and source = ?
           order by updated_at desc, path desc
           limit ?
         )`,
        cwd,
        source,
        cwd,
        source,
        REVIEW_SEEN_MAX_PATHS_PER_BUCKET
      )
      const buckets = await tx.all<BucketRow>(
        `select cwd, source, max(updated_at) as max_ts
         from review_seen_state
         group by cwd, source
         order by max_ts desc`
      )
      const evicted: ReviewSeenBucketSnapshot[] = []
      for (const row of buckets.slice(REVIEW_SEEN_MAX_BUCKETS)) {
        await tx.run(
          'delete from review_seen_state where cwd = ? and source = ?',
          row.cwd,
          row.source
        )
        const evictedSource: ReviewSeenSource = row.source === 'last-turn' ? 'last-turn' : 'git'
        evicted.push({ cwd: row.cwd, source: evictedSource, entries: [], revision: rev })
      }
      return { snapshot: await readBucket(tx, cwd, source, rev), evicted }
    })

  return {
    list(cwd, source) {
      return db.transaction(async (tx) => {
        const rev = await readRevision(tx)
        if (source) return [await readBucket(tx, cwd, source, rev)]
        return [await readBucket(tx, cwd, 'git', rev), await readBucket(tx, cwd, 'last-turn', rev)]
      })
    },

    markWithEvictions,

    async mark(cwd, source, entries, now = Date.now()) {
      return (await markWithEvictions(cwd, source, entries, now)).snapshot
    },

    unmark(cwd, source, filePath) {
      return db.transaction(async (tx) => {
        const rev = await bumpRevision(tx, Date.now())
        await tx.run(
          'delete from review_seen_state where cwd = ? and source = ? and path = ?',
          cwd,
          source,
          filePath
        )
        return readBucket(tx, cwd, source, rev)
      })
    },

    clear(cwd, source) {
      return db.transaction(async (tx) => {
        const rev = await bumpRevision(tx, Date.now())
        if (source) {
          await tx.run('delete from review_seen_state where cwd = ? and source = ?', cwd, source)
          return [{ cwd, source, entries: [], revision: rev }]
        }
        await tx.run('delete from review_seen_state where cwd = ?', cwd)
        return [
          { cwd, source: 'git', entries: [], revision: rev },
          { cwd, source: 'last-turn', entries: [], revision: rev },
        ]
      })
    },
  }
}
