export interface NumstatEntry {
  /** Destination path, workspace-relative. For a rename, the new path. */
  path: string
  /** Rename source, or null for an add, modify or delete. */
  from: string | null
  /** Line counts; 0 for a binary entry (`-` in numstat). */
  added: number
  removed: number
}

/**
 * Parse `git diff --numstat -z` output. Renames are unambiguous there — the row is
 * `added\tremoved\t\0old\0new\0` — unlike `--stat`'s `old => new` string, which a file
 * name may itself contain (#288 follow-up). `-z` also never quotes special names.
 */
export function parseNumstatZEntries(output: string): NumstatEntry[] {
  if (!output) return []
  const entries: NumstatEntry[] = []
  const tokens = output.split('\0')
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (!token) continue
    const parts = token.split('\t')
    if (parts.length < 3) continue
    let from: string | null = null
    let targetPath = parts.slice(2).join('\t')
    if (targetPath === '') {
      // Rename row: the next two NUL fields are the old and new paths.
      const oldPath = tokens[i + 1]
      const newPath = tokens[i + 2]
      i += 2
      if (!oldPath || !newPath) continue
      from = oldPath
      targetPath = newPath
    }
    const added = parts[0] === '-' ? 0 : Number.parseInt(parts[0], 10)
    const removed = parts[1] === '-' ? 0 : Number.parseInt(parts[1], 10)
    if (!Number.isFinite(added) || !Number.isFinite(removed)) continue
    entries.push({ path: targetPath, from, added, removed })
  }
  return entries
}
