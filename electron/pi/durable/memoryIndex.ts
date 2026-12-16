/**
 * Compact Markdown heading-index compression for oversized `MEMORY.md` files,
 * plus UTF-8-safe byte slicing that never splits multi-byte codepoints.
 */

const HEADING_RE = /^#{1,3}\s+(.+)$/
const BULLET_RE = /^[-*]\s+(.+)$/
const MAX_PREVIEW_ITEMS_PER_SECTION = 3
const MAX_PREVIEW_LINE_BYTES = 160

/** Slice UTF-8 text to at most `maxBytes` without splitting a multi-byte codepoint. */
export function sliceUtf8Safe(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf-8') <= maxBytes) return text
  let bytes = 0
  let out = ''
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, 'utf-8')
    if (bytes + chBytes > maxBytes) break
    out += ch
    bytes += chBytes
  }
  return out.trimEnd()
}

interface ParsedMemorySection {
  heading: string
  items: string[]
}

function truncatePreviewLine(line: string): string {
  if (Buffer.byteLength(line, 'utf-8') <= MAX_PREVIEW_LINE_BYTES) return line
  return `${sliceUtf8Safe(line, MAX_PREVIEW_LINE_BYTES - 3)}…`
}

/**
 * Compress a Markdown `MEMORY.md` containing `#{1,3}` headings into a compact
 * heading index (up to 3 preview items per section). Returns `null` when the
 * document has no Markdown headings so callers can fall back to line/byte slicing.
 */
export function buildMemoryHeadingIndex(raw: string): string | null {
  const sections: ParsedMemorySection[] = []
  let current: ParsedMemorySection | null = null
  let hasHeading = false

  let inFence = false
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (/^```/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence || !trimmed) continue
    const headingMatch = HEADING_RE.exec(trimmed)
    if (headingMatch?.[1]) {
      hasHeading = true
      if (current) sections.push(current)
      current = { heading: trimmed, items: [] }
      continue
    }
    if (!current) continue
    const bulletMatch = BULLET_RE.exec(trimmed)
    if (bulletMatch?.[1]) {
      current.items.push(`- ${bulletMatch[1].trim()}`)
    } else if (current.items.length === 0) {
      current.items.push(`- ${trimmed}`)
    }
  }
  if (current) sections.push(current)
  if (!hasHeading || sections.length === 0) return null

  const out: string[] = []
  for (const section of sections) {
    out.push(section.heading)
    const preview = section.items.slice(0, MAX_PREVIEW_ITEMS_PER_SECTION)
    for (const item of preview) out.push(truncatePreviewLine(item))
    const extra = section.items.length - preview.length
    if (extra > 0) out.push(`- (+${extra} more)`)
  }
  const rawBytes = Buffer.byteLength(raw, 'utf-8')
  return `${out.join('\n')}\n\n[... indexed MEMORY.md (${rawBytes} bytes); read the file directly for full entries ...]`
}
