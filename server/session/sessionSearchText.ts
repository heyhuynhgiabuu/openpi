import { z } from 'zod'

export const SEARCH_MAX_ENTRY_BYTES = 8 * 1024
export const SEARCH_MAX_TOKENS = 12
export const SEARCH_MAX_QUERY_LEN = 256
const BASE64_BLOB_RE = /data:[^;\s]+;base64,[A-Za-z0-9+/=]{64,}|[A-Za-z0-9+/=]{256,}/g

const entryRecordReadSchema = z.object({
  id: z.number().int().optional(),
  kind: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
  model: z.array(z.unknown()).optional(),
})

/**
 * Converts arbitrary user/agent search input into a safe SQLite FTS5 query by tokenizing on
 * Unicode word characters and double-quoting every token as a literal phrase.
 * Prevents syntax errors and operator injection (`"`, `*`, `:`, `-`, `NEAR`, `NOT`, etc.).
 */
export function buildSafeFtsQuery(raw: string): string | null {
  const bounded = raw.slice(0, SEARCH_MAX_QUERY_LEN)
  const tokens = (bounded.match(/[\p{L}\p{N}_]+/gu) ?? []).slice(0, SEARCH_MAX_TOKENS)
  if (tokens.length === 0) return null
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(' ')
}

function truncateUtf8(text: string, maxBytes: number): string {
  const clean = text.replace(BASE64_BLOB_RE, '[blob]').trim()
  if (Buffer.byteLength(clean, 'utf8') <= maxBytes) return clean
  let out = ''
  let bytes = 0
  for (const ch of clean) {
    const step = Buffer.byteLength(ch, 'utf8')
    if (bytes + step > maxBytes) break
    out += ch
    bytes += step
  }
  return out
}

export function extractIndexedText(recordJson: string): { role: string; content: string } | null {
  let raw: unknown
  try {
    raw = JSON.parse(recordJson)
  } catch {
    return null
  }
  const parsed = entryRecordReadSchema.safeParse(raw)
  if (!parsed.success) return null
  const { kind, data, model } = parsed.data
  if (kind === 'openpi.bash' && data?.excludeFromContext === true) return null
  if (!model || model.length === 0) return null

  const parts: string[] = []
  let role = ''
  for (const msg of model) {
    if (!msg || typeof msg !== 'object') continue
    const rec = msg as { role?: unknown; content?: unknown }
    if (rec.role !== 'user' && rec.role !== 'assistant') continue
    if (!role) role = rec.role
    if (typeof rec.content === 'string') {
      parts.push(rec.content)
      continue
    }
    if (!Array.isArray(rec.content)) continue
    for (const block of rec.content) {
      if (typeof block === 'string') {
        parts.push(block)
      } else if (
        block &&
        typeof block === 'object' &&
        (block as { type?: unknown }).type === 'text' &&
        typeof (block as { text?: unknown }).text === 'string'
      ) {
        parts.push((block as { text: string }).text)
      }
    }
  }
  if (!role || parts.length === 0) return null
  const content = truncateUtf8(parts.join('\n'), SEARCH_MAX_ENTRY_BYTES)
  if (!content) return null
  return { role, content }
}
