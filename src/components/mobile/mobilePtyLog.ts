export const DEFAULT_PTY_LOG_MAX_LINES = 400
export const DEFAULT_PTY_LOG_MAX_CHARS = 64_000
const MAX_CARRY_CHARS = 4096

const ESC_CODE = 0x1b
const BEL_CODE = 0x07
const CR_CODE = 0x0d
const LF_CODE = 0x0a
const TAB_CODE = 0x09
const C1_ST_CODE = 0x9c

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

function isC1StringIntroducer(code: number): boolean {
  return code === 0x90 || code === 0x98 || code === 0x9d || code === 0x9e || code === 0x9f
}

function isEscStringIntroducer(code: number): boolean {
  return code === 0x5d || code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f
}

export interface ParsedPtyLogChunk {
  readonly cleared: boolean
  readonly text: string
}

export interface PtyLogParser {
  parse(raw: string): ParsedPtyLogChunk
  append(prev: string, rawChunk: string, maxLines?: number, maxChars?: number): string
  reset(): void
}

function applyTailBounds(
  prev: string,
  parsed: ParsedPtyLogChunk,
  maxLines: number,
  maxChars: number
): string {
  let combined = parsed.cleared ? parsed.text : prev + parsed.text
  if (combined.length > maxChars) {
    combined = combined.slice(combined.length - maxChars)
  }
  const lines = combined.split('\n')
  if (lines.length > maxLines) {
    combined = lines.slice(lines.length - maxLines).join('\n')
  }
  return combined
}

/**
 * Stateful VT100/ANSI log parser that preserves incomplete escape sequences and split `\r\n`
 * across arbitrary PTY chunk boundaries. Bounds unfinished carry at 4 KiB by transitioning to
 * discard mode rather than leaking escape payloads as plain text.
 */
export function createPtyLogParser(): PtyLogParser {
  let carry = ''
  let discardMode: 'none' | 'csi' | 'osc' | 'osc_esc' = 'none'
  let pendingCr = false

  const reset = () => {
    carry = ''
    discardMode = 'none'
    pendingCr = false
  }

  const parse = (raw: string): ParsedPtyLogChunk => {
    let cleared = false
    let out = ''
    let buf = raw
    let i = 0

    if (discardMode !== 'none') {
      while (i < buf.length && discardMode !== 'none') {
        const b = buf.charCodeAt(i)
        i += 1
        if (discardMode === 'csi') {
          if (b >= 0x40 && b <= 0x7e) discardMode = 'none'
        } else if (discardMode === 'osc') {
          if (b === BEL_CODE || b === C1_ST_CODE) discardMode = 'none'
          else if (b === ESC_CODE) discardMode = 'osc_esc'
        } else {
          if (b === 0x5c || b === BEL_CODE || b === C1_ST_CODE) discardMode = 'none'
          else if (b !== ESC_CODE) discardMode = 'osc'
        }
      }
      if (i >= buf.length) return { cleared, text: out }
      buf = buf.slice(i)
      i = 0
    } else if (carry.length > 0) {
      buf = carry + raw
      carry = ''
    }

    if (pendingCr && buf.length > 0) {
      pendingCr = false
      if (buf.charCodeAt(0) !== LF_CODE) out += '\n'
    }

    const parkIncomplete = (start: number, mode: 'csi' | 'osc' | 'osc_esc') => {
      const slice = buf.slice(start)
      if (slice.length > MAX_CARRY_CHARS) {
        discardMode = mode
      } else {
        carry = slice
      }
    }

    while (i < buf.length) {
      const code = buf.charCodeAt(i)
      if (code === ESC_CODE) {
        if (i + 1 >= buf.length) {
          carry = '\x1b'
          break
        }
        const next = buf.charCodeAt(i + 1)
        // CSI: ESC [ params final-byte (0x40..0x7e)
        if (next === 0x5b) {
          let j = i + 2
          let terminated = false
          while (j < buf.length) {
            const b = buf.charCodeAt(j)
            if (b >= 0x40 && b <= 0x7e) {
              const params = buf.slice(i + 2, j)
              if (b === 0x4a && (params === '2' || params === '3')) {
                cleared = true
                out = ''
              }
              j += 1
              terminated = true
              break
            }
            j += 1
          }
          if (!terminated) {
            parkIncomplete(i, 'csi')
            break
          }
          i = j
          continue
        }
        // OSC / DCS / SOS / PM / APC terminated by BEL, C1 ST, or ESC \
        if (isEscStringIntroducer(next)) {
          let j = i + 2
          let terminated = false
          let endsWithEsc = false
          while (j < buf.length) {
            const b = buf.charCodeAt(j)
            if (b === BEL_CODE || b === C1_ST_CODE) {
              j += 1
              terminated = true
              break
            }
            if (b === ESC_CODE) {
              if (j + 1 >= buf.length) {
                endsWithEsc = true
                break
              }
              if (buf.charCodeAt(j + 1) === 0x5c) {
                j += 2
                terminated = true
                break
              }
            }
            j += 1
          }
          if (!terminated) {
            parkIncomplete(i, endsWithEsc ? 'osc_esc' : 'osc')
            break
          }
          i = j
          continue
        }
        // ISO-2022 nF: ESC + intermediate (0x20..0x2f) + final (0x30..0x7e)
        if (next >= 0x20 && next <= 0x2f) {
          let j = i + 2
          while (j < buf.length && buf.charCodeAt(j) >= 0x20 && buf.charCodeAt(j) <= 0x2f) j += 1
          if (j >= buf.length) {
            parkIncomplete(i, 'csi')
            break
          }
          if (buf.charCodeAt(j) >= 0x30 && buf.charCodeAt(j) <= 0x7e) j += 1
          i = j
          continue
        }
        i += 2
        continue
      }

      // 8-bit C1 CSI (0x9b)
      if (code === 0x9b) {
        let j = i + 1
        let terminated = false
        while (j < buf.length) {
          const b = buf.charCodeAt(j)
          if (b >= 0x40 && b <= 0x7e) {
            const params = buf.slice(i + 1, j)
            if (b === 0x4a && (params === '2' || params === '3')) {
              cleared = true
              out = ''
            }
            j += 1
            terminated = true
            break
          }
          j += 1
        }
        if (!terminated) {
          parkIncomplete(i, 'csi')
          break
        }
        i = j
        continue
      }

      // 8-bit C1 OSC/DCS/SOS/PM/APC
      if (isC1StringIntroducer(code)) {
        let j = i + 1
        let terminated = false
        let endsWithEsc = false
        while (j < buf.length) {
          const b = buf.charCodeAt(j)
          if (b === BEL_CODE || b === C1_ST_CODE) {
            j += 1
            terminated = true
            break
          }
          if (b === ESC_CODE) {
            if (j + 1 >= buf.length) {
              endsWithEsc = true
              break
            }
            if (buf.charCodeAt(j + 1) === 0x5c) {
              j += 2
              terminated = true
              break
            }
          }
          j += 1
        }
        if (!terminated) {
          parkIncomplete(i, endsWithEsc ? 'osc_esc' : 'osc')
          break
        }
        i = j
        continue
      }

      if (code === CR_CODE) {
        if (i + 1 >= buf.length) {
          pendingCr = true
          break
        }
        if (buf.charCodeAt(i + 1) !== LF_CODE) out += '\n'
        i += 1
        continue
      }

      if (!isUnsafeBidiOrControl(code)) out += buf[i]
      i += 1
    }

    return { cleared, text: out }
  }

  const append = (
    prev: string,
    rawChunk: string,
    maxLines = DEFAULT_PTY_LOG_MAX_LINES,
    maxChars = DEFAULT_PTY_LOG_MAX_CHARS
  ): string => applyTailBounds(prev, parse(rawChunk), maxLines, maxChars)

  return { parse, append, reset }
}

/** Single-chunk convenience wrapper around `createPtyLogParser()`. */
export function parsePtyLogChunk(raw: string): ParsedPtyLogChunk {
  return createPtyLogParser().parse(raw)
}

/** Appends a raw PTY chunk onto a bounded plain-text tail buffer, resetting on clear-screen. */
export function appendPtyLogChunk(
  prev: string,
  rawChunk: string,
  maxLines = DEFAULT_PTY_LOG_MAX_LINES,
  maxChars = DEFAULT_PTY_LOG_MAX_CHARS
): string {
  return createPtyLogParser().append(prev, rawChunk, maxLines, maxChars)
}
