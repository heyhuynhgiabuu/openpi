/**
 * workbenchContext — lazily-collected context about what the user is looking at,
 * scoped per active session/conversation so switching conversations never leaks
 * editor or terminal hints across threads.
 */

import type { WebContents } from 'electron'

export interface WorkbenchContext {
  cwd: string | null
  visibleFile: string | null
  visibleFileAbs: string | null
  terminalOutput: string | null
  updatedAt: string | null
}

const DEFAULT_SESSION_KEY = '__default__'

function emptyContext(): WorkbenchContext {
  return {
    cwd: null,
    visibleFile: null,
    visibleFileAbs: null,
    terminalOutput: null,
    updatedAt: null,
  }
}

const contexts = new Map<string, WorkbenchContext>()
let activeSessionKey = DEFAULT_SESSION_KEY
let sender: WebContents | null = null

function readContext(sessionKey?: string | null): WorkbenchContext {
  const key = sessionKey ?? activeSessionKey
  return contexts.get(key) ?? emptyContext()
}

function writeContext(next: WorkbenchContext, sessionKey?: string | null): void {
  const key = sessionKey ?? activeSessionKey
  contexts.set(key, next)
  if (key === activeSessionKey) broadcast(next)
}

export function bindWebContents(webContents: WebContents | null): void {
  sender = webContents
}

export function setActiveWorkbenchSession(sessionKey: string | null): void {
  activeSessionKey = sessionKey || DEFAULT_SESSION_KEY
  broadcast(readContext(activeSessionKey))
}

export function updateCwd(cwd: string | null, sessionKey?: string | null): void {
  const current = readContext(sessionKey)
  writeContext({ ...current, cwd, updatedAt: new Date().toISOString() }, sessionKey)
}

export function updateVisibleFile(
  relPath: string | null,
  absPath: string | null,
  sessionKey?: string | null
): void {
  const current = readContext(sessionKey)
  writeContext(
    {
      ...current,
      visibleFile: relPath,
      visibleFileAbs: absPath,
      updatedAt: new Date().toISOString(),
    },
    sessionKey
  )
}

export function updateTerminalOutput(output: string | null, sessionKey?: string | null): void {
  const current = readContext(sessionKey)
  writeContext(
    { ...current, terminalOutput: output, updatedAt: new Date().toISOString() },
    sessionKey
  )
}

function broadcast(ctx: WorkbenchContext): void {
  if (sender && !sender.isDestroyed()) {
    sender.send('openpi:workbench-context-changed', ctx)
  }
}

export function getWorkbenchContext(sessionKey?: string | null): WorkbenchContext {
  return { ...readContext(sessionKey) }
}

// Skip virtual URLs (e.g. openpi-diff://review) — only real filesystem paths are useful as "Viewing file" hints.
const LOCAL_PATH = /^([a-zA-Z]:[\\/]|\/)/
export function isLocalFilePath(filePath: string): boolean {
  return LOCAL_PATH.test(filePath)
}

export function buildWorkbenchContextPrefix(sessionKey?: string | null): string | null {
  const ctx = readContext(sessionKey)
  const parts: string[] = []

  if (ctx.cwd) {
    parts.push(`Workspace: ${ctx.cwd}`)
  }

  if (ctx.visibleFile && isLocalFilePath(ctx.visibleFile)) {
    const abs = ctx.visibleFileAbs ? ` (${ctx.visibleFileAbs})` : ''
    parts.push(`Viewing file: ${ctx.visibleFile}${abs}`)
  }

  if (ctx.terminalOutput) {
    const cleaned = ctx.terminalOutput.trim()
    if (cleaned.length > 0) {
      parts.push(`Terminal output:\n\`\`\`\n${cleaned}\n\`\`\``)
    }
  }

  if (parts.length === 0) return null

  return `<workbench_context>\n${parts.join('\n')}\n</workbench_context>`
}
