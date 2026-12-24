import type { PtySessionInfo } from '../../lib/ipc/api'
import { displayNameForWorkspaceLocation, isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { sanitizeTerminalTitle, terminalCwdLabel } from './shellIntegration'

export interface TermTab {
  id: string
  ptyId?: string
  label: string
  cwd: string
  isRemote?: boolean
  renamed?: boolean
  hasLiveTitle?: boolean
  exited?: boolean
}

export function buildRestoredTerminalTabs(
  cwd: string,
  sessions: readonly PtySessionInfo[],
  nextId: () => string
): TermTab[] {
  return sessions
    .filter((s) => s.alive && s.cwd === cwd)
    .map((s) => ({
      id: nextId(),
      ptyId: s.id,
      cwd: s.cwd,
      isRemote: false,
      label: terminalLabel(s.cwd, false),
    }))
}

export const DEFAULT_TERMINAL_HEIGHT = 260
export const TERMINAL_HEIGHT_PREF_KEY = 'terminalHeight'
export const clampTerminalHeight = (value: number): number => Math.min(800, Math.max(120, value))

export function restoreWorkspaceTerminals(
  cwd: string,
  listFn: () => Promise<PtySessionInfo[]>,
  nextId: () => string
): Promise<TermTab[]> {
  return listFn()
    .then((sessions) => buildRestoredTerminalTabs(cwd, sessions, nextId))
    .catch(() => [])
}

export function terminalLabel(cwd: string, isRemote = isRemoteWorkspaceKey(cwd)): string {
  return isRemote
    ? `ssh · ${isRemoteWorkspaceKey(cwd) ? displayNameForWorkspaceLocation(cwd) : terminalCwdLabel(cwd) || 'remote'}`
    : `shell · ${terminalCwdLabel(cwd) || 'terminal'}`
}

export function applyTerminalCwdChange(tabs: TermTab[], id: string, cwd: string): TermTab[] {
  return tabs.map((t) => {
    if (t.id !== id) return t
    // Prompt-time OSC 633 re-emits the same cwd on every Enter; preserve live OSC titles.
    if (t.cwd === cwd) return t
    const nextLabel = terminalLabel(cwd, t.isRemote === true)
    return {
      ...t,
      cwd,
      hasLiveTitle: false,
      label: t.renamed ? t.label : nextLabel,
    }
  })
}

export function applyTerminalTitleChange(tabs: TermTab[], id: string, rawTitle: string): TermTab[] {
  return tabs.map((t) => {
    if (t.id !== id || t.renamed) return t
    const clean = sanitizeTerminalTitle(rawTitle)
    if (!clean) {
      const fallback = terminalLabel(t.cwd, t.isRemote === true)
      if (!t.hasLiveTitle && t.label === fallback) return t
      return { ...t, hasLiveTitle: false, label: fallback }
    }
    if (t.hasLiveTitle && t.label === clean) return t
    return { ...t, hasLiveTitle: true, label: clean }
  })
}
