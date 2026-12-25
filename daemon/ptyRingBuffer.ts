export const DEFAULT_PTY_SCROLLBACK_BYTES = 256 * 1024

function trimLeadingBytesUtf16Safe(value: string, maxBytes: number): string {
  if (maxBytes <= 0 || value.length === 0) return ''
  let bytes = 0
  let start = value.length
  for (let i = value.length - 1; i >= 0; i -= 1) {
    const code = value.charCodeAt(i)
    let charBytes: number
    let step = 1
    if (code >= 0xdc00 && code <= 0xdfff && i > 0) {
      const prev = value.charCodeAt(i - 1)
      if (prev >= 0xd800 && prev <= 0xdbff) {
        charBytes = 4
        step = 2
      } else {
        charBytes = 3
      }
    } else if (code <= 0x7f) {
      charBytes = 1
    } else if (code <= 0x7ff) {
      charBytes = 2
    } else {
      charBytes = 3
    }
    if (bytes + charBytes > maxBytes) break
    bytes += charBytes
    start = i - (step - 1)
    if (step === 2) i -= 1
  }
  const sliced = value.slice(start)
  if (sliced.length > 0) {
    const first = sliced.charCodeAt(0)
    if (first >= 0xdc00 && first <= 0xdfff) return sliced.slice(1)
  }
  return sliced
}

/**
 * Bounded RAM-only UTF-8 scrollback ring buffer for persistent PTY sessions.
 * Never persisted to SQLite or disk; trims oldest output without splitting surrogate pairs.
 */
export class PtyRingBuffer {
  private readonly chunks: string[] = []
  private readonly chunkBytes: number[] = []
  private totalBytes = 0

  constructor(private readonly maxBytes = DEFAULT_PTY_SCROLLBACK_BYTES) {}

  push(chunk: string): void {
    if (chunk.length === 0 || this.maxBytes <= 0) return
    const bytes = Buffer.byteLength(chunk, 'utf8')
    if (bytes >= this.maxBytes) {
      this.chunks.length = 0
      this.chunkBytes.length = 0
      const trimmed = trimLeadingBytesUtf16Safe(chunk, this.maxBytes)
      if (trimmed.length > 0) {
        const trimmedBytes = Buffer.byteLength(trimmed, 'utf8')
        this.chunks.push(trimmed)
        this.chunkBytes.push(trimmedBytes)
        this.totalBytes = trimmedBytes
      } else {
        this.totalBytes = 0
      }
      return
    }
    this.chunks.push(chunk)
    this.chunkBytes.push(bytes)
    this.totalBytes += bytes
    while (this.totalBytes > this.maxBytes && this.chunks.length > 0) {
      const drop = this.chunkBytes.shift() ?? 0
      this.chunks.shift()
      this.totalBytes = Math.max(0, this.totalBytes - drop)
    }
  }

  snapshot(): string {
    return this.chunks.join('')
  }

  byteLength(): number {
    return this.totalBytes
  }

  clear(): void {
    this.chunks.length = 0
    this.chunkBytes.length = 0
    this.totalBytes = 0
  }
}
