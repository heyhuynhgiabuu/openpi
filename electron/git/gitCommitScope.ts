import * as fs from 'node:fs'
import * as path from 'node:path'
import simpleGit from 'simple-git'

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
 * For a whole-index commit, refuse when the index holds staged changes the caller did not
 * select, so nothing staged elsewhere (the agent, a terminal) rides along unseen.
 */
export async function assertIndexMatchesSelection(git: Git, selected: string[]): Promise<void> {
  // --relative: cwd-relative names, like the selected paths; outside-workspace entries are
  // refused earlier by assertIndexInsideWorkspace.
  const staged = (
    await git.raw(['diff', '--cached', '--name-only', '--no-renames', '--relative', '-z'])
  ).split('\0')
  const chosen = new Set(selected)
  const extra = staged.filter((p) => p && !chosen.has(p))
  if (extra.length > 0) {
    throw new Error(
      `A merge or cherry-pick commit takes every staged change, and these are staged but not selected: ${extra.slice(0, 3).join(', ')}${extra.length > 3 ? ', …' : ''}. Select or unstage them first.`
    )
  }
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
      const removed = from !== '' && !fs.existsSync(path.join(cwd, from))
      if (status.startsWith('R') && removed && selected.has(to) && !selected.has(from)) {
        sources.push(from)
      }
    } else {
      i += 1
    }
  }
  return [...paths, ...sources]
}
