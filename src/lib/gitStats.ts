/** Workspace Git counts shown in the TopBar and on the Changes badges. */
export interface GitStats {
  added: number
  removed: number
  /** Untracked files: already included in `changed`. */
  untracked: number
  /** Distinct changed paths, untracked included; the Git panel's own count. */
  changed: number
}

interface GitStatusCounts {
  totalAdded: number
  totalRemoved: number
  files: ReadonlyArray<{ path: string; status: string }>
}

export function gitStatsFromStatus(status: GitStatusCounts): GitStats {
  return {
    added: status.totalAdded,
    removed: status.totalRemoved,
    untracked: status.files.filter((file) => file.status === '?').length,
    // A partly staged file is listed twice (staged and unstaged); it is one change.
    changed: new Set(status.files.map((file) => file.path)).size,
  }
}

/** The number on a Changes badge, or null to hide it. */
export function gitChangeCount(stats: GitStats | null | undefined): number | null {
  return stats && stats.changed > 0 ? stats.changed : null
}
