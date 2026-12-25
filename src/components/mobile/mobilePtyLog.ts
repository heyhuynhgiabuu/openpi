export const DEFAULT_PTY_LOG_MAX_LINES = 400
export const DEFAULT_PTY_LOG_MAX_CHARS = 64_000

const ESC_CODE = 0x1b
const BEL_CODE = 0x07
const CR_CODE = 0x0d
const LF_CODE = 0x0a
const TAB_CODE = 0x09

function isUnsafeBidiOrControl(code: number): boolean {
  if (code === LF_CODE || code === TAB_CODE) return false
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  )
}

export interface ParsedPtyLogChunk {
  readonly cleared: boolean
  readonly text: string
}

/**
 * Strips VT100/ANSI CSI, OSC (including OSC 633), DCS/APC/PM/SOS, 2-byte ESC sequences,
 * and unsafe C0/C1/bidi controls for safe plain-text mobile log rendering.
 * Detects clear-screen CSI sequences (`ESC[2J` / `ESC[3J`) before stripping.
 */
export function parsePtyLogChunk(raw: string): ParsedPtyLogChunk {
  let cleared = false
  let out = ''
  let i = 0
  while (i < raw.length) {
    const code = raw.charCodeAt(i)
    if (code === ESC_CODE) {
      const next = raw.charCodeAt(i + 1)
      // CSI: ESC [ params final-byte (0x40..0x7e)
      if (next === 0x5b) {
        let j = i + 2
        while (j < raw.length) {
          const b = raw.charCodeAt(j)
          if (b >= 0x40 && b <= 0x7e) {
            const params = raw.slice(i + 2, j)
            if (b === 0x4a && (params === '2' || params === '3')) {
              cleared = true
              out = ''
            }
            j += 1
            break
          }
          j += 1
        }
        i = j
        continue
      }
      // OSC (ESC ]) or DCS/SOS/PM/APC (ESC P / X / ^ / _) terminated by BEL or ST (ESC \)
      if (next === 0x5d || next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
        let j = i + 2
        while (j < raw.length) {
          const b = raw.charCodeAt(j)
          if (b === BEL_CODE) {
            j += 1
            break
          }
          if (b === ESC_CODE && raw.charCodeAt(j + 1) === 0x5c) {
            j += 2
            break
          }
          j += 1
        }
        i = j
        continue
      }
      // ISO-2022 nF sequences: ESC + intermediate bytes (0x20..0x2f) + final byte (0x30..0x7e), e.g. ESC(B
      if (next >= 0x20 && next <= 0x2f) {
        let j = i + 2
        while (j < raw.length && raw.charCodeAt(j) >= 0x20 && raw.charCodeAt(j) <= 0x2f) j += 1
        if (j < raw.length && raw.charCodeAt(j) >= 0x30 && raw.charCodeAt(j) <= 0x7e) j += 1
        i = j
        continue
      }
      // 2-byte ESC sequence (or trailing ESC)
      i += Math.min(2, raw.length - i)
      continue
    }
    // 8-bit C1 CSI (0x9b)
    if (code === 0x9b) {
      let j = i + 1
      while (j < raw.length) {
        const b = raw.charCodeAt(j)
        j += 1
        if (b >= 0x40 && b <= 0x7e) break
      }
      i = j
      continue
    }
    if (code === CR_CODE) {
      if (raw.charCodeAt(i + 1) !== LF_CODE) out += '\n'
      i += 1
      continue
    }
    if (!isUnsafeBidiOrControl(code)) out += raw[i]
    i += 1
  }
  return { cleared, text: out }
}

/** Appends a raw PTY chunk onto a bounded plain-text tail buffer, resetting on clear-screen. */
export function appendPtyLogChunk(
  prev: string,
  rawChunk: string,
  maxLines = DEFAULT_PTY_LOG_MAX_LINES,
  maxChars = DEFAULT_PTY_LOG_MAX_CHARS
): string {
  const { cleared, text } = parsePtyLogChunk(rawChunk)
  let combined = cleared ? text : prev + text
  if (combined.length > maxChars) {
    combined = combined.slice(combined.length - maxChars)
  }
  const lines = combined.split('\n')
  if (lines.length > maxLines) {
    combined = lines.slice(lines.length - maxLines).join('\n')
  }
  return combined
}
