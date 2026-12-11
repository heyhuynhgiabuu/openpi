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
  // Strip only git's line ending: whitespace can be part of a directory name (` sub/`).
  return out.replace(/\r?\n$/, '')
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

interface PorcelainEntry extends WorkspaceFileStatus {
  from?: string
}

/**
 * Parse `git status --porcelain=v1 -z` (`XY path\0`; a rename/copy in either column adds `\0from`). Paths are
 * taken verbatim — simple-git's parser trims them, which breaks names with leading spaces.
 */
export function parsePorcelainZ(output: string): PorcelainEntry[] {
  const fields = output.split('\0')
  const entries: PorcelainEntry[] = []
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i] ?? ''
    if (field.length < 4 || field[2] !== ' ') continue
    const index = field[0] ?? ' '
    const workingDir = field[1] ?? ' '
    const entry: PorcelainEntry = { index, working_dir: workingDir, path: field.slice(3) }
    // Either column can carry a rename/copy (worktree renames come from intent-to-add files).
    if (/[RC]/.test(index) || /[RC]/.test(workingDir)) {
      i += 1
      entry.from = fields[i] ?? ''
    }
    entries.push(entry)
  }
  return entries
}

/**
 * Entries under the workspace, with workspace-relative paths. A rename across the boundary shows
 * only its in-workspace side: added when moved in, deleted when moved out.
 */
export function workspaceStatusFiles(
  entries: readonly PorcelainEntry[],
  prefix: string
): WorkspaceFileStatus[] {
  const files: WorkspaceFileStatus[] = []
  for (const f of entries) {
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

/**
 * Branch/tracking info from simple-git plus workspace-relative files from our own porcelain
 * parse, both read under the caller's git lock.
 */
export async function getWorkspaceStatus(
  git: SimpleGit
): Promise<{ status: StatusResult; prefix: string; files: WorkspaceFileStatus[] }> {
  const [status, porcelain, prefix] = await Promise.all([
    git.status(),
    git.raw(['status', '--porcelain=v1', '-z', '-uall']),
    getWorkspacePrefix(git),
  ])
  return { status, prefix, files: workspaceStatusFiles(parsePorcelainZ(porcelain), prefix) }
}
