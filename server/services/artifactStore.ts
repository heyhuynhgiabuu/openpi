import { randomBytes } from 'node:crypto'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import {
  ARTIFACT_ID_RE,
  ARTIFACT_MAX_HTML_BYTES,
  ARTIFACT_MAX_PER_CONVERSATION,
  ARTIFACT_TITLE_MAX_LEN,
  validateArtifactStateJson,
  type SandboxedArtifactDetail,
  type SandboxedArtifactSummary,
} from '../../src/lib/ipc/sandboxedArtifacts'

export const ARTIFACT_ROUTE_PREFIX = '/api/files/artifact/'

const summaryRowSchema = z.object({
  id: z.string(),
  conversation_id: z.number().int(),
  title: z.string(),
  version: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
})

const detailRowSchema = summaryRowSchema.extend({
  state_json: z.string(),
})

const serveRowSchema = z.object({
  id: z.string(),
  conversation_id: z.number().int(),
  html: z.string(),
})

const countRowSchema = z.object({ count: z.number().int() })

export class ArtifactStoreError extends Error {
  readonly status: 400 | 404 | 413 | 429
  readonly code: string

  constructor(status: 400 | 404 | 413 | 429, code: string, message: string) {
    super(message)
    this.name = 'ArtifactStoreError'
    this.status = status
    this.code = code
  }
}

export interface ArtifactStore {
  publish(input: {
    conversationId: number
    title: string
    html: string
    artifactId?: string
    initialState?: unknown
  }): Promise<SandboxedArtifactSummary>
  list(conversationId: number): Promise<SandboxedArtifactSummary[]>
  get(id: string): Promise<SandboxedArtifactDetail | null>
  getForServe(id: string): Promise<{ id: string; conversationId: number; html: string } | null>
  setState(id: string, state: unknown): Promise<SandboxedArtifactDetail | null>
  delete(id: string): Promise<boolean>
}

function toSummary(row: z.infer<typeof summaryRowSchema>): SandboxedArtifactSummary {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    title: row.title,
    version: row.version,
    url: `${ARTIFACT_ROUTE_PREFIX}${row.id}`,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function parseStateJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

function normalizeTitle(raw: string): string {
  const trimmed = raw.trim().slice(0, ARTIFACT_TITLE_MAX_LEN)
  if (!trimmed) {
    throw new ArtifactStoreError(400, 'invalid_title', 'Artifact title must not be empty')
  }
  return trimmed
}

function assertHtmlSize(html: string): void {
  if (Buffer.byteLength(html, 'utf8') > ARTIFACT_MAX_HTML_BYTES) {
    throw new ArtifactStoreError(
      413,
      'artifact_too_large',
      `Artifact HTML exceeds ${ARTIFACT_MAX_HTML_BYTES} byte limit`
    )
  }
}

export function createArtifactStore(
  db: SqliteDatabase,
  now: () => Date = () => new Date()
): ArtifactStore {
  return {
    async publish(input) {
      const title = normalizeTitle(input.title)
      assertHtmlSize(input.html)
      const stateCheck =
        input.initialState === undefined ? null : validateArtifactStateJson(input.initialState)
      if (stateCheck && !stateCheck.ok) {
        throw new ArtifactStoreError(400, 'invalid_state', stateCheck.error)
      }
      const ts = now().toISOString()

      if (input.artifactId !== undefined) {
        if (!ARTIFACT_ID_RE.test(input.artifactId)) {
          throw new ArtifactStoreError(400, 'invalid_artifact_id', 'Invalid artifact id')
        }
        const artifactId = input.artifactId
        return db.transaction(async (tx) => {
          const existing = await tx.get<Record<string, unknown>>(
            `select id, conversation_id, title, version, created_at, updated_at
             from conversation_artifacts where id = ?`,
            artifactId
          )
          const parsedExisting = existing ? summaryRowSchema.safeParse(existing) : null
          if (
            !parsedExisting?.success ||
            parsedExisting.data.conversation_id !== input.conversationId
          ) {
            throw new ArtifactStoreError(
              404,
              'artifact_not_found',
              'Artifact not found in this conversation'
            )
          }
          const nextVersion = parsedExisting.data.version + 1
          if (stateCheck) {
            await tx.run(
              `update conversation_artifacts
               set title = ?, html = ?, state_json = ?, version = ?, updated_at = ?
               where id = ? and conversation_id = ?`,
              title,
              input.html,
              stateCheck.json,
              nextVersion,
              ts,
              artifactId,
              input.conversationId
            )
          } else {
            await tx.run(
              `update conversation_artifacts
               set title = ?, html = ?, version = ?, updated_at = ?
               where id = ? and conversation_id = ?`,
              title,
              input.html,
              nextVersion,
              ts,
              artifactId,
              input.conversationId
            )
          }
          return toSummary({
            ...parsedExisting.data,
            title,
            version: nextVersion,
            updated_at: ts,
          })
        })
      }

      return db.transaction(async (tx) => {
        const countRow = await tx.get<Record<string, unknown>>(
          'select count(*) as count from conversation_artifacts where conversation_id = ?',
          input.conversationId
        )
        const count = countRow ? countRowSchema.safeParse(countRow) : null
        if (count?.success && count.data.count >= ARTIFACT_MAX_PER_CONVERSATION) {
          throw new ArtifactStoreError(
            429,
            'artifact_quota_exceeded',
            `Conversation reached max ${ARTIFACT_MAX_PER_CONVERSATION} artifacts`
          )
        }

        const id = randomBytes(12).toString('base64url')
        const stateJson = stateCheck?.json ?? '{}'
        await tx.run(
          `insert into conversation_artifacts
             (id, conversation_id, title, html, state_json, version, created_at, updated_at)
           values (?, ?, ?, ?, ?, 1, ?, ?)`,
          id,
          input.conversationId,
          title,
          input.html,
          stateJson,
          ts,
          ts
        )
        return toSummary({
          id,
          conversation_id: input.conversationId,
          title,
          version: 1,
          created_at: ts,
          updated_at: ts,
        })
      })
    },

    async list(conversationId) {
      const rows = await db.all<Record<string, unknown>>(
        `select id, conversation_id, title, version, created_at, updated_at
         from conversation_artifacts
         where conversation_id = ?
         order by updated_at desc, id asc`,
        conversationId
      )
      const items: SandboxedArtifactSummary[] = []
      for (const row of rows) {
        const parsed = summaryRowSchema.safeParse(row)
        if (parsed.success) items.push(toSummary(parsed.data))
      }
      return items
    },

    async get(id) {
      if (!ARTIFACT_ID_RE.test(id)) return null
      const row = await db.get<Record<string, unknown>>(
        `select id, conversation_id, title, state_json, version, created_at, updated_at
         from conversation_artifacts where id = ?`,
        id
      )
      const parsed = row ? detailRowSchema.safeParse(row) : null
      if (!parsed?.success) return null
      return {
        ...toSummary(parsed.data),
        state: parseStateJson(parsed.data.state_json),
      }
    },

    async getForServe(id) {
      if (!ARTIFACT_ID_RE.test(id)) return null
      const row = await db.get<Record<string, unknown>>(
        'select id, conversation_id, html from conversation_artifacts where id = ?',
        id
      )
      const parsed = row ? serveRowSchema.safeParse(row) : null
      if (!parsed?.success) return null
      return {
        id: parsed.data.id,
        conversationId: parsed.data.conversation_id,
        html: parsed.data.html,
      }
    },

    async setState(id, state) {
      if (!ARTIFACT_ID_RE.test(id)) return null
      const check = validateArtifactStateJson(state)
      if (!check.ok) throw new ArtifactStoreError(400, 'invalid_state', check.error)
      const ts = now().toISOString()
      const updated = await db.runCounted(
        'update conversation_artifacts set state_json = ?, updated_at = ? where id = ?',
        check.json,
        ts,
        id
      )
      if (updated === 0) return null
      return this.get(id)
    },

    async delete(id) {
      if (!ARTIFACT_ID_RE.test(id)) return false
      const deleted = await db.runCounted('delete from conversation_artifacts where id = ?', id)
      return deleted > 0
    },
  }
}
