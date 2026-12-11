/**
 * Subfolder workspaces (#217): git runs with the workspace as cwd, so pathspecs and fs joins are
 * workspace-relative, but git *outputs* (status, diff headers, `rev:path` specs) are repo-root-
 * relative. These helpers translate outputs to workspace-relative paths and drop anything outside
 * the workspace. With an empty prefix (workspace = repo root) every helper is the identity.
 */

import type { SimpleGit, StatusResult } from 'simple-git'

/** `git rev-parse --show-prefix`: '' at the repo root, else e.g. `sub/dir/`. Not cached. */
export async function getWorkspacePrefix(git: SimpleGit): Promise<string> {
  const out = await git.raw(['rev-parse', '--show-prefix'])
  return out.trim()
}

/** Repo-root-relative path → workspace-relative, or null when it lies outside the workspace. */
export function toWorkspacePath(prefix: string, repoPath: string): string | null {
  if (!prefix) return repoPath
  return repoPath.startsWith(prefix) && repoPath.length > prefix.length
    ? repoPath.slice(prefix.length)
    : null
}

/** A `git show` spec resolved against the cwd (`HEAD:./p`, `:./p` for the index). */
export function showSpec(rev: string, filePath: string): string {
  return `${rev}:./${filePath}`
}

export interface WorkspaceFileStatus {
  path: string
  index: string
  working_dir: string
}

/**
 * Status entries under the workspace, with workspace-relative paths. A rename across the
 * boundary shows only its in-workspace side: added when moved in, deleted when moved out.
 */
export function workspaceStatusFiles(status: StatusResult, prefix: string): WorkspaceFileStatus[] {
  const files: WorkspaceFileStatus[] = []
  for (const f of status.files) {
    const to = toWorkspacePath(prefix, f.path)
    const from = f.from === undefined ? undefined : toWorkspacePath(prefix, f.from)
    if (to !== null) {
      const movedIn = f.from !== undefined && from === null && f.index === 'R'
      files.push({ path: to, index: movedIn ? 'A' : f.index, working_dir: f.working_dir })
    } else if (from) {
      // The working-dir column describes the outside destination, not the removed source.
      files.push({ path: from, index: f.index === 'R' ? 'D' : f.index, working_dir: ' ' })
    }
  }
  return files
}

/** Status plus workspace-relative files, in one call so both come from the same snapshot. */
export async function getWorkspaceStatus(
  git: SimpleGit
): Promise<{ status: StatusResult; prefix: string; files: WorkspaceFileStatus[] }> {
  const [status, prefix] = await Promise.all([git.status(), getWorkspacePrefix(git)])
  return { status, prefix, files: workspaceStatusFiles(status, prefix) }
}
