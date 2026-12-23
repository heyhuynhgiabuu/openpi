import path from 'node:path'

const BLOCKED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.exe',
  '.dll',
  '.dylib',
  '.so',
  '.app',
  '.dmg',
  '.pkg',
  '.msi',
  '.bat',
  '.cmd',
  '.jar',
  '.html',
  '.htm',
  '.xhtml',
  '.svg',
  '.svgz',
])

const BLOCKED_MIMES: ReadonlySet<string> = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'application/x-executable',
  'application/x-mach-binary',
  'application/x-msdownload',
  'application/x-dosexec',
  'application/x-sharedlib',
  'application/java-archive',
])

const ALLOWED_TEXT_MIMES: ReadonlySet<string> = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/tab-separated-values',
  'application/json',
  'application/xml',
  'text/xml',
  'application/yaml',
  'text/yaml',
  'application/x-yaml',
])

const INLINE_MEDIA_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/mp4',
  'audio/webm',
  'audio/flac',
  'video/mp4',
  'video/webm',
  'video/quicktime',
])

const ALLOWED_BINARY_MIMES: ReadonlySet<string> = new Set([
  ...INLINE_MEDIA_MIMES,
  'application/zip',
  'application/x-zip-compressed',
  'application/gzip',
  'application/x-gzip',
])

const textDecoder = new TextDecoder('utf-8', { fatal: true })

export function sanitizeAttachmentBaseName(rawName: string): string {
  const base = path.basename(rawName.trim())
  const cleaned = base
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[._-]+/, '')
    .slice(0, 80)
  return cleaned || 'file'
}

export function isInlineMediaMime(mimeType: string): boolean {
  return INLINE_MEDIA_MIMES.has(mimeType.toLowerCase())
}

export function isBlockedAttachmentFile(fileName: string, mimeType: string): boolean {
  const normalizedName = fileName.trim().replace(/[.\s]+$/, '')
  const ext = path.extname(normalizedName).toLowerCase()
  const mime = mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (BLOCKED_EXTENSIONS.has(ext) || BLOCKED_MIMES.has(mime)) return true
  if (!ALLOWED_BINARY_MIMES.has(mime) && !ALLOWED_TEXT_MIMES.has(mime)) return true
  return false
}

export function isExecutableMagic(header: Uint8Array): boolean {
  if (header.length >= 4) {
    // ELF
    if (header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46) {
      return true
    }
    // Mach-O 32/64 & universal fat binary (`>>> 0` keeps bit-31 values unsigned).
    const u32be =
      (((header[0] ?? 0) << 24) |
        ((header[1] ?? 0) << 16) |
        ((header[2] ?? 0) << 8) |
        (header[3] ?? 0)) >>>
      0
    if (
      u32be === 0xfeedface ||
      u32be === 0xcefaedfe ||
      u32be === 0xfeedfacf ||
      u32be === 0xcffaedfe ||
      u32be === 0xcafebabe
    ) {
      return true
    }
  }
  // PE/MZ
  if (header.length >= 2 && header[0] === 0x4d && header[1] === 0x5a) return true
  return false
}

function matchesBinaryMagic(mime: string, h: Uint8Array): boolean {
  if (h.length < 4) return false
  switch (mime) {
    case 'image/png':
      return (
        h.length >= 8 &&
        h[0] === 0x89 &&
        h[1] === 0x50 &&
        h[2] === 0x4e &&
        h[3] === 0x47 &&
        h[4] === 0x0d &&
        h[5] === 0x0a &&
        h[6] === 0x1a &&
        h[7] === 0x0a
      )
    case 'image/jpeg':
      return h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff
    case 'image/gif':
      return h.length >= 6 && h[0] === 0x47 && h[1] === 0x49 && h[2] === 0x46 && h[3] === 0x38
    case 'image/webp':
      return (
        h.length >= 12 &&
        h[0] === 0x52 &&
        h[1] === 0x49 &&
        h[2] === 0x46 &&
        h[3] === 0x46 &&
        h[8] === 0x57 &&
        h[9] === 0x45 &&
        h[10] === 0x42 &&
        h[11] === 0x50
      )
    case 'application/pdf':
      return (
        h.length >= 5 &&
        h[0] === 0x25 &&
        h[1] === 0x50 &&
        h[2] === 0x44 &&
        h[3] === 0x46 &&
        h[4] === 0x2d
      )
    case 'audio/mpeg':
    case 'audio/mp3':
      return (
        (h[0] === 0x49 && h[1] === 0x44 && h[2] === 0x33) ||
        (h[0] === 0xff && ((h[1] ?? 0) & 0xe0) === 0xe0)
      )
    case 'audio/wav':
    case 'audio/x-wav':
      return (
        h.length >= 12 &&
        h[0] === 0x52 &&
        h[1] === 0x49 &&
        h[2] === 0x46 &&
        h[3] === 0x46 &&
        h[8] === 0x57 &&
        h[9] === 0x41 &&
        h[10] === 0x56 &&
        h[11] === 0x45
      )
    case 'audio/ogg':
      return h[0] === 0x4f && h[1] === 0x67 && h[2] === 0x67 && h[3] === 0x53
    case 'audio/flac':
      return h[0] === 0x66 && h[1] === 0x4c && h[2] === 0x61 && h[3] === 0x43
    case 'audio/mp4':
    case 'video/mp4':
    case 'video/quicktime':
      return h.length >= 8 && h[4] === 0x66 && h[5] === 0x74 && h[6] === 0x79 && h[7] === 0x70
    case 'audio/webm':
    case 'video/webm':
      return h[0] === 0x1a && h[1] === 0x45 && h[2] === 0xdf && h[3] === 0xa3
    case 'application/zip':
    case 'application/x-zip-compressed':
      return h[0] === 0x50 && h[1] === 0x4b && (h[2] === 0x03 || h[2] === 0x05 || h[2] === 0x07)
    case 'application/gzip':
    case 'application/x-gzip':
      return h[0] === 0x1f && h[1] === 0x8b
    default:
      return false
  }
}

const HTML_OR_SVG_ROOT_RE = /(?:<!doctype\s+(?:html|svg)\b|<html[\s/>]|<svg[\s/>])/iy
const WS_STICKY_RE = /\s+/y
const lenientTextDecoder = new TextDecoder('utf-8', { fatal: false })

function hasHtmlOrSvgPrefix(sample: string): boolean {
  let i = 0
  while (i < sample.length) {
    WS_STICKY_RE.lastIndex = i
    const ws = WS_STICKY_RE.exec(sample)
    if (ws) i = WS_STICKY_RE.lastIndex
    if (sample.startsWith('<?', i)) {
      const close = sample.indexOf('?>', i + 2)
      if (close === -1) return false
      i = close + 2
      continue
    }
    if (sample.startsWith('<!--', i)) {
      const close = sample.indexOf('-->', i + 4)
      if (close === -1) return false
      i = close + 3
      continue
    }
    break
  }
  HTML_OR_SVG_ROOT_RE.lastIndex = i
  return HTML_OR_SVG_ROOT_RE.test(sample)
}

/** Prefix-only HTML/SVG sniff that tolerates multi-byte UTF-8 truncated at the sniff window boundary. */
export function isHtmlOrSvgTextPrefix(bytes: Uint8Array): boolean {
  return hasHtmlOrSvgPrefix(lenientTextDecoder.decode(bytes))
}

export function validateAttachmentContent(mimeType: string, bytes: Uint8Array): boolean {
  const mime = mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (bytes.length === 0 || isExecutableMagic(bytes)) return false
  if (ALLOWED_BINARY_MIMES.has(mime)) return matchesBinaryMagic(mime, bytes)
  if (!ALLOWED_TEXT_MIMES.has(mime)) return false
  if (bytes.includes(0)) return false
  try {
    const sample = textDecoder.decode(bytes)
    // Reject disguised HTML/SVG payloads even when uploaded as text/plain (incl. XML/comment prefixes).
    if (hasHtmlOrSvgPrefix(sample)) return false
    return true
  } catch {
    return false
  }
}

const EXT_MIME_MAP = new Map<string, string>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.pdf', 'application/pdf'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.flac', 'audio/flac'],
  ['.m4a', 'audio/mp4'],
  ['.mp4', 'video/mp4'],
  ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'],
  ['.zip', 'application/zip'],
  ['.gz', 'application/gzip'],
  ['.json', 'application/json'],
  ['.csv', 'text/csv'],
  ['.tsv', 'text/tab-separated-values'],
  ['.md', 'text/markdown'],
  ['.xml', 'application/xml'],
  ['.yaml', 'application/yaml'],
  ['.yml', 'application/yaml'],
])

export function inferMimeFromAttachmentName(id: string): string {
  return EXT_MIME_MAP.get(path.extname(id).toLowerCase()) ?? 'text/plain; charset=utf-8'
}
