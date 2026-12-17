import { displayNameForWorkspaceLocation, isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { sanitizeTerminalTitle, terminalCwdLabel } from './shellIntegration'

export interface TermTab {
  id: string
  label: string
  cwd: string
  isRemote?: boolean
  renamed?: boolean
  hasLiveTitle?: boolean
  exited?: boolean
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
