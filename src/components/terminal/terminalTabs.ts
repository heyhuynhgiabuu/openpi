import { DaemonRpcError } from '../../lib/daemon/daemonClient'
import type { PtySessionInfo } from '../../lib/ipc/api'
import { displayNameForWorkspaceLocation, isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import {
  sanitizeTerminalTitle,
  stripUnsafeTerminalControls,
  terminalCwdLabel,
} from './shellIntegration'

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

export function createTerminalTab(cwd: string, nextId: () => string): TermTab {
  const isRemote = isRemoteWorkspaceKey(cwd)
  return { id: nextId(), cwd, isRemote, label: terminalLabel(cwd, isRemote) }
}

export function setTerminalTabPtyId(tabs: TermTab[], id: string, ptyId: string): TermTab[] {
  return tabs.map((t) => (t.id === id && t.ptyId !== ptyId ? { ...t, ptyId, exited: false } : t))
}

export function dropMismatchedWorkspaceTabs(tabs: TermTab[], cwd: string) {
  const isRemote = isRemoteWorkspaceKey(cwd)
  const removedIds = new Set(tabs.filter((t) => Boolean(t.isRemote) !== isRemote).map((t) => t.id))
  return { kept: tabs.filter((t) => !removedIds.has(t.id)), removedIds }
}

export function restoreWorkspaceTerminals(
  cwd: string,
  listFn: () => Promise<PtySessionInfo[]>,
  nextId: () => string
): Promise<TermTab[]> {
  return listFn()
    .then((sessions) => buildRestoredTerminalTabs(cwd, sessions, nextId))
    .catch(() => [])
}

export function formatTerminalExitBanner(disconnected?: boolean): string {
  return disconnected
    ? '\r\n[Connection lost — reopen tab or terminal panel to reconnect]\r\n'
    : '\r\n[Process exited]\r\n'
}

export function formatTerminalOpenError(err: unknown, cwd: string): string {
  if (err instanceof DaemonRpcError && err.code === 'workspace_not_allowed') {
    const safeCwd = stripUnsafeTerminalControls(cwd)
    if (safeCwd.trim().length > 0) {
      const quoted = safeCwd.replaceAll("'", "'\\''")
      return `Terminal unavailable: "${safeCwd}" is not a registered workspace. Switch to a registered workspace or run: coca workspace add '${quoted}'`
    }
    return 'Terminal unavailable: workspace is not registered. Switch to a registered workspace or register it with coca workspace add.'
  }
  return `Failed to open terminal: ${stripUnsafeTerminalControls(String(err))}`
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
