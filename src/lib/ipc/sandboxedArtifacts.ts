import { z } from 'zod'

export const ARTIFACT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
export const ARTIFACT_TITLE_MAX_LEN = 120
export const ARTIFACT_MAX_HTML_BYTES = 2 * 1024 * 1024
export const ARTIFACT_MAX_STATE_BYTES = 64 * 1024
export const ARTIFACT_MAX_STATE_DEPTH = 16
export const ARTIFACT_MAX_PER_CONVERSATION = 32
export const ARTIFACT_URL_RE = /^\/api\/files\/artifact\/[A-Za-z0-9_-]{8,64}$/

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

export const artifactIdSchema = z.string().regex(ARTIFACT_ID_RE, 'Invalid artifact id')

export const artifactSummarySchema = z.object({
  id: artifactIdSchema,
  conversationId: z.number().int().positive(),
  title: z.string().min(1).max(ARTIFACT_TITLE_MAX_LEN),
  version: z.number().int().positive(),
  url: z.string().regex(ARTIFACT_URL_RE, 'Invalid artifact url'),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
})
export type SandboxedArtifactSummary = z.infer<typeof artifactSummarySchema>

export const artifactDetailSchema = artifactSummarySchema.extend({
  state: z.unknown(),
})
export type SandboxedArtifactDetail = z.infer<typeof artifactDetailSchema>

export const listArtifactsRequestSchema = z
  .object({ conversationId: z.number().int().positive() })
  .strict()
export const listArtifactsResultSchema = z.object({
  artifacts: z.array(artifactSummarySchema),
})

export const getArtifactRequestSchema = z.object({ id: artifactIdSchema }).strict()

export const setArtifactStateRequestSchema = z
  .object({
    id: artifactIdSchema,
    state: z.unknown(),
  })
  .strict()
  .refine((v) => Object.hasOwn(v, 'state') && v.state !== undefined, {
    message: 'state is required',
  })

export const deleteArtifactRequestSchema = z.object({ id: artifactIdSchema }).strict()

export function validateArtifactStateJson(
  value: unknown
): { ok: true; json: string; normalized: unknown } | { ok: false; error: string } {
  const seen = new WeakSet<object>()
  // Bound expanded bytes across shared non-circular references so DAG bombs abort in <1ms.
  let estimatedBytes = 0
  const charge = (bytes: number): string | null => {
    estimatedBytes += bytes
    return estimatedBytes > ARTIFACT_MAX_STATE_BYTES
      ? `Artifact state exceeds ${ARTIFACT_MAX_STATE_BYTES} byte limit`
      : null
  }
  const inspect = (node: unknown, depth: number): string | null => {
    if (depth > ARTIFACT_MAX_STATE_DEPTH) {
      return `Artifact state exceeds max nesting depth (${ARTIFACT_MAX_STATE_DEPTH})`
    }
    if (node === null) return charge(4)
    if (node === undefined) return 'Artifact state must not be undefined'
    if (typeof node === 'string') return charge(node.length + 2)
    if (typeof node === 'boolean') return charge(node ? 4 : 5)
    if (typeof node === 'number') {
      return Number.isFinite(node)
        ? charge(String(node).length)
        : 'Artifact state must contain only finite numbers'
    }
    if (typeof node !== 'object') {
      return 'Artifact state must be valid JSON'
    }
    if (seen.has(node)) return 'Artifact state must not contain circular references'
    seen.add(node)
    try {
      const openErr = charge(2)
      if (openErr) return openErr
      if (Array.isArray(node)) {
        for (const item of node) {
          const err = inspect(item, depth + 1)
          if (err) return err
          const commaErr = charge(1)
          if (commaErr) return commaErr
        }
        return null
      }
      for (const key of Object.getOwnPropertyNames(node)) {
        if (FORBIDDEN_KEYS.has(key)) {
          return `Artifact state contains forbidden key "${key}"`
        }
        const keyErr = charge(key.length + 4)
        if (keyErr) return keyErr
        const err = inspect((node as Record<string, unknown>)[key], depth + 1)
        if (err) return err
      }
      return null
    } catch {
      return 'Artifact state must be valid JSON'
    } finally {
      seen.delete(node)
    }
  }

  const structError = inspect(value, 0)
  if (structError) return { ok: false, error: structError }

  let json: string
  try {
    json = JSON.stringify(value)
  } catch {
    return { ok: false, error: 'Artifact state must be JSON-serializable' }
  }
  if (json === undefined) return { ok: false, error: 'Artifact state must be JSON-serializable' }
  if (new TextEncoder().encode(json).byteLength > ARTIFACT_MAX_STATE_BYTES) {
    return { ok: false, error: `Artifact state exceeds ${ARTIFACT_MAX_STATE_BYTES} byte limit` }
  }
  return { ok: true, json, normalized: JSON.parse(json) }
}
