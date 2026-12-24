import type { SqliteDatabase, SqliteExecutor } from '@earendil-works/chord/sqlite'

export const REVIEW_SEEN_MAX_BUCKETS = 32
export const REVIEW_SEEN_MAX_PATHS_PER_BUCKET = 500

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
}

export interface ReviewSeenStore {
  list(cwd: string, source?: ReviewSeenSource): Promise<ReviewSeenBucketSnapshot[]>
  mark(
    cwd: string,
    source: ReviewSeenSource,
    entries: ReadonlyArray<ReviewSeenEntryInput>,
    now?: number
  ): Promise<ReviewSeenBucketSnapshot>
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
  source: ReviewSeenSource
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
  }
}

export function createReviewSeenStore(db: SqliteDatabase): ReviewSeenStore {
  let seeded = false
  let lastTs = 0
  const nextTs = (nowMs: number): number => {
    lastTs = Math.max(lastTs + 1, nowMs * 1_000)
    return lastTs
  }

  return {
    async list(cwd, source) {
      if (source) return [await readBucket(db, cwd, source)]
      return [await readBucket(db, cwd, 'git'), await readBucket(db, cwd, 'last-turn')]
    },

    mark(cwd, source, entries, now = Date.now()) {
      return db.transaction(async (tx) => {
        if (!seeded) {
          const row = await tx.get<{ max_ts: number }>(
            'select coalesce(max(updated_at), 0) as max_ts from review_seen_state'
          )
          lastTs = Math.max(lastTs, Number(row?.max_ts ?? 0))
          seeded = true
        }
        for (const entry of entries) {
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
            nextTs(now)
          )
        }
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
        for (const evicted of buckets.slice(REVIEW_SEEN_MAX_BUCKETS)) {
          await tx.run(
            'delete from review_seen_state where cwd = ? and source = ?',
            evicted.cwd,
            evicted.source
          )
        }
        return readBucket(tx, cwd, source)
      })
    },

    unmark(cwd, source, filePath) {
      return db.transaction(async (tx) => {
        await tx.run(
          'delete from review_seen_state where cwd = ? and source = ? and path = ?',
          cwd,
          source,
          filePath
        )
        return readBucket(tx, cwd, source)
      })
    },

    clear(cwd, source) {
      return db.transaction(async (tx) => {
        if (source) {
          await tx.run('delete from review_seen_state where cwd = ? and source = ?', cwd, source)
          return [{ cwd, source, entries: [] }]
        }
        await tx.run('delete from review_seen_state where cwd = ?', cwd)
        return [
          { cwd, source: 'git', entries: [] },
          { cwd, source: 'last-turn', entries: [] },
        ]
      })
    },
  }
}
