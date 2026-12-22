import * as fs from 'node:fs'
import * as path from 'node:path'
import simpleGit from 'simple-git'
import { literalPathspec } from './gitInternal'

type Git = ReturnType<typeof simpleGit>

async function refExists(git: Git, ref: string): Promise<boolean> {
  // simple-git rejects only when stderr is non-empty, and `--quiet` silences it: a missing
  // ref resolves to empty output, an existing one to its id.
  const out = await git.raw(['rev-parse', '--quiet', '--verify', ref]).catch(() => '')
  return out.trim() !== ''
}

/**
 * Git refuses a partial (`--only`) commit while a merge or cherry-pick is being concluded:
 * that commit must take the whole index. A revert or a stopped rebase still allows `--only`.
 */
export async function mustCommitWholeIndex(git: Git): Promise<boolean> {
  return (await refExists(git, 'MERGE_HEAD')) || (await refExists(git, 'CHERRY_PICK_HEAD'))
}

/**
 * Two selected paths that differ only in case: a case-only rename (file or directory), which
 * git cannot commit with `--only` on a case-insensitive disk ("will not add file alias").
 */
export function hasCaseOnlyRename(paths: string[]): boolean {
  const seen = new Set<string>()
  const lowered = new Set<string>()
  for (const p of paths) {
    if (seen.has(p)) continue
    seen.add(p)
    const key = p.toLowerCase()
    if (lowered.has(key)) return true
    lowered.add(key)
  }
  return false
}

/**
 * Staged paths the caller did not select. `--relative` gives cwd-relative names, like the
 * selected paths; outside-workspace entries are refused earlier by assertIndexInsideWorkspace.
 */
export async function stagedOutsideSelection(git: Git, selected: string[]): Promise<string[]> {
  const staged = (
    await git.raw(['diff', '--cached', '--name-only', '--no-renames', '--relative', '-z'])
  ).split('\0')
  const chosen = new Set(selected)
  return staged.filter((p) => p && !chosen.has(p))
}

/**
 * Whether `relPath` exists under `cwd` with exactly this case in every segment. On a
 * case-insensitive disk (macOS, Windows) `Foo.txt` or `Dir/a` still "exists" after
 * `git mv Foo.txt foo.txt` or a directory-case rename, though that name is gone.
 */
export function existsWithExactCase(cwd: string, relPath: string): boolean {
  if (!fs.existsSync(path.join(cwd, relPath))) return false
  let dir = cwd
  for (const segment of relPath.split('/').filter(Boolean)) {
    // NFC both sides: macOS keeps decomposed names on disk, git reports them precomposed.
    const wanted = segment.normalize('NFC')
    try {
      if (!fs.readdirSync(dir).some((entry) => entry.normalize('NFC') === wanted)) return false
    } catch {
      return false
    }
    dir = path.join(dir, segment)
  }
  return true
}

/**
 * The panel shows a staged rename as one row (its destination), so a selection names only the
 * new path. Add each selected rename's source that is gone from disk, so the commit also
 * records the old path's removal and protected-path checks see it too.
 */
export async function withRenameSources(cwd: string, paths: string[]): Promise<string[]> {
  const out = await simpleGit({ baseDir: cwd }).raw([
    'diff',
    '--cached',
    '--name-status',
    '-M',
    '--relative',
    '-z',
  ])
  const fields = out.split('\0')
  const selected = new Set(paths)
  const sources: string[] = []
  for (let i = 0; i < fields.length; i += 1) {
    const status = fields[i] ?? ''
    if (!status) continue
    if (status.startsWith('R') || status.startsWith('C')) {
      const from = fields[i + 1] ?? ''
      const to = fields[i + 2] ?? ''
      i += 2
      // Only a source gone from disk: a file recreated at the old path (often untracked or
      // ignored) was not selected and must not be staged into the commit.
      const removed = from !== '' && !existsWithExactCase(cwd, from)
      if (status.startsWith('R') && removed && selected.has(to) && !selected.has(from)) {
        sources.push(from)
      }
    } else {
      i += 1
    }
  }
  return [...paths, ...sources]
}

/**
 * Every file a Git action on these paths could reach: a directory name selects all tracked and
 * untracked files under it, ignored ones included, because staging retries an ignored path with
 * `git add --force`. Protected-path checks must see these, not just the names the renderer
 * sent. Paths come back relative to `cwd`, like the inputs.
 */
export async function filesUnderPathspecs(cwd: string, paths: string[]): Promise<string[]> {
  if (paths.length === 0) return []
  const out = await simpleGit({ baseDir: cwd }).raw([
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--',
    ...paths.map(literalPathspec),
  ])
  return [...new Set(out.split('\0').filter((file) => file !== ''))]
}
