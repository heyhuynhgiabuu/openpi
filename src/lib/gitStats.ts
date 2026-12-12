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

/** Distinct changed paths, untracked included — the one rule the panel and the badges share. */
export function countChangedPaths(files: ReadonlyArray<{ path: string }> | undefined): number {
  if (!files || files.length === 0) return 0
  return new Set(files.map((file) => file.path)).size
}

export function gitStatsFromStatus(status: GitStatusCounts): GitStats {
  return {
    added: status.totalAdded,
    removed: status.totalRemoved,
    untracked: status.files.filter((file) => file.status === '?').length,
    changed: countChangedPaths(status.files),
  }
}

/** The number on a Changes badge, or null to hide it. */
export function gitChangeCount(stats: GitStats | null | undefined): number | null {
  return stats && stats.changed > 0 ? stats.changed : null
}
