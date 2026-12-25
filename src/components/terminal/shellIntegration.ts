const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const OSC_633_PREFIX = `${ESC}]633;`

export interface ParsedTerminalIntegrationData {
  data: string
  cwd: string | null
  promptStart: boolean
}

export function parseTerminalIntegrationData(data: string): ParsedTerminalIntegrationData {
  let cwd: string | null = null
  let promptStart = false
  let visible = ''
  let cursor = 0

  while (cursor < data.length) {
    const start = data.indexOf(OSC_633_PREFIX, cursor)
    if (start === -1) {
      visible += data.slice(cursor)
      break
    }

    visible += data.slice(cursor, start)
    const payloadStart = start + OSC_633_PREFIX.length
    const belEnd = data.indexOf(BEL, payloadStart)
    const stEnd = data.indexOf(`${ESC}\\`, payloadStart)
    const hasBel = belEnd !== -1
    const hasSt = stEnd !== -1

    if (!hasBel && !hasSt) {
      visible += data.slice(start)
      break
    }

    const payloadEnd = hasBel && (!hasSt || belEnd < stEnd) ? belEnd : stEnd
    const payload = data.slice(payloadStart, payloadEnd)
    if (payload === 'A') {
      promptStart = true
    } else if (payload.startsWith('P;Cwd=')) {
      const nextCwd = payload.slice('P;Cwd='.length).trim()
      if (nextCwd) cwd = nextCwd
    }

    cursor = payloadEnd + (payloadEnd === stEnd ? 2 : 1)
  }

  return { data: visible, cwd, promptStart }
}

export function terminalCwdLabel(cwd: string): string {
  const normalized = cwd.replace(/\\+/g, '/').replace(/\/+$/g, '')
  if (!normalized || normalized === '/') return normalized || cwd
  return normalized.split('/').pop() || normalized
}

const MAX_TERMINAL_TITLE_LENGTH = 80

function isUnsafeTitleCode(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  )
}

export function stripUnsafeTerminalControls(raw: string): string {
  let stripped = ''
  for (let i = 0; i < raw.length; i += 1) {
    if (!isUnsafeTitleCode(raw.charCodeAt(i))) stripped += raw[i]
  }
  return stripped
}

export function sanitizeTerminalTitle(raw: string): string | null {
  const cleaned = stripUnsafeTerminalControls(raw).replace(/\s+/g, ' ').trim()
  if (!cleaned) return null
  return cleaned.slice(0, MAX_TERMINAL_TITLE_LENGTH).trim() || null
}
