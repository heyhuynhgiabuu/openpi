import { isRemoteWorkspaceKey, parseWorkspaceLocation } from './workspaceLocation'

export type SessionLocationKind = 'worktree' | 'ssh' | 'local'

export interface SessionLocationMeta {
  kind: SessionLocationKind
  label: 'Worktree' | 'SSH' | 'Local'
  title: string
}

export function resolveSessionLocation(params: {
  workspacePath: string
  worktreeBranch?: string | null
}): SessionLocationMeta | null {
  const trimmed = params.workspacePath.trim()
  if (params.worktreeBranch) {
    return {
      kind: 'worktree',
      label: 'Worktree',
      title: `Isolated Git worktree (${params.worktreeBranch})`,
    }
  }
  if (isRemoteWorkspaceKey(trimmed)) {
    try {
      const parsed = parseWorkspaceLocation(trimmed)
      if (parsed.kind === 'remote') {
        return {
          kind: 'ssh',
          label: 'SSH',
          title: `Remote SSH workspace (${parsed.targetId}: ${parsed.remoteCwd})`,
        }
      }
    } catch {
      // Fall back to generic remote title when key is malformed.
    }
    return {
      kind: 'ssh',
      label: 'SSH',
      title: 'Remote SSH workspace',
    }
  }
  if (!trimmed) return null
  return {
    kind: 'local',
    label: 'Local',
    title: `Local workspace (${trimmed})`,
  }
}

export function formatWorkspaceTooltip(workspacePath: string, workspaceName: string): string {
  const trimmed = workspacePath.trim()
  if (isRemoteWorkspaceKey(trimmed)) {
    try {
      const parsed = parseWorkspaceLocation(trimmed)
      if (parsed.kind === 'remote') {
        return `${parsed.targetId}:${parsed.remoteCwd} — Change workspace`
      }
    } catch {
      // Fall back to workspace display name.
    }
    return workspaceName ? `${workspaceName} — Change workspace` : 'Change workspace'
  }
  if (trimmed) return `${trimmed} — Change workspace`
  return workspaceName ? `${workspaceName} — Change workspace` : 'Change workspace'
}
