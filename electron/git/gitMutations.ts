/**
 * gitMutations.ts — All git mutation operations for OpenPi.
 *
 * Extracted from gitHost.ts. Every function creates its own simple-git instance;
 * there is no shared module state.
 *
 * NEVER uses `git add .` or `git add -A`; always passes explicit file paths.
 *
 * All operations are serialized through withGitLock to prevent index.lock
 * conflicts when multiple operations fire concurrently.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import simpleGit from 'simple-git'
import type { GitSyncAction, GitSyncResult } from '../../src/lib/ipc'
import {
  existsWithExactCase,
  hasCaseOnlyRename,
  mustCommitWholeIndex,
  stagedOutsideSelection,
} from './gitCommitScope'
import { assertSafeGitPathspec, literalPathspec } from './gitInternal'
import { getWorkspacePrefix, toWorkspacePath } from './gitPrefix'
import { assertSafeBranchName } from './gitRef'
import { withGitLock } from './gitLock'

// ─── Stage / unstage ──────────────────────────────────────────────────────

export async function stageFile(cwd: string, filePath: string): Promise<void> {
  const safePath = assertSafeGitPathspec(filePath)
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    const existsOnDisk = fs.existsSync(path.join(cwd, safePath))

    if (!existsOnDisk) {
      // File was deleted from the working tree.
      // Stage the deletion by removing it from the index.
      try {
        await git.rm(['--cached', '--', literalPathspec(safePath)])
      } catch {
        // Not in the index either (ghost entry) — nothing to stage.
      }
      return
    }

    // File exists on disk — normal staging.
    // Retry with --force for files inside gitignored directories.
    try {
      await git.add(['--', literalPathspec(safePath)])
    } catch (err) {
      if (String(err).includes('ignored by one of your .gitignore files')) {
        await git.add(['--force', '--', literalPathspec(safePath)])
        return
      }
      throw err
    }
  })
}

export async function unstageFile(cwd: string, filePath: string): Promise<void> {
  const safePath = assertSafeGitPathspec(filePath)
  return withGitLock(cwd, async () => {
    await simpleGit({ baseDir: cwd }).reset(['HEAD', '--', literalPathspec(safePath)])
  })
}

// ─── Commit ───────────────────────────────────────────────────────────────

async function assertIndexInsideWorkspace(git: ReturnType<typeof simpleGit>): Promise<void> {
  const prefix = await getWorkspacePrefix(git)
  if (!prefix) return
  // --no-renames: a rename into the workspace must also list its outside source.
  // --no-relative: repo-root paths for every staged entry, even with diff.relative=true.
  const staged = (
    await git.raw(['diff', '--cached', '--name-only', '--no-renames', '--no-relative', '-z'])
  ).split('\0')
  const outside = staged.filter((p) => p && toWorkspacePath(prefix, p) === null)
  if (outside.length > 0) {
    throw new Error(
      `Changes outside this workspace are staged (${outside.slice(0, 3).join(', ')}${outside.length > 3 ? ', …' : ''}). Unstage them before committing here.`
    )
  }
}

async function headId(git: ReturnType<typeof simpleGit>): Promise<string> {
  // An unborn branch has no HEAD yet: empty, so its first commit still counts as a change.
  return (await git.raw(['rev-parse', '--quiet', '--verify', 'HEAD']).catch(() => '')).trim()
}

async function existsInHead(git: ReturnType<typeof simpleGit>, filePath: string): Promise<boolean> {
  try {
    // `./` resolves the path against cwd, like the pathspecs above, even in a subfolder.
    await git.raw(['cat-file', '-e', `HEAD:./${filePath}`])
    return true
  } catch {
    return false
  }
}

export async function commitFiles(
  cwd: string,
  paths: string[],
  message: string,
  push = false,
  options: { amend?: boolean; signoff?: boolean } = {}
): Promise<void> {
  const safePaths = paths.map((p) => assertSafeGitPathspec(p))
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    // `git commit` takes the whole index; in a subfolder workspace refuse to sweep in staged
    // changes from outside it, which the panel cannot show (#217). Checked before staging so a
    // refusal leaves the index untouched; the loop below only stages workspace paths.
    await assertIndexInsideWorkspace(git)
    // Stage each file explicitly — never use `git add .`
    const committable: string[] = []
    for (const p of safePaths) {
      // Exact case: after a case-only rename the old name is gone even on a case-insensitive disk.
      const existsOnDisk = existsWithExactCase(cwd, p)
      if (!existsOnDisk) {
        try {
          await git.rm(['--cached', '--', literalPathspec(p)])
        } catch {
          /* already out of the index */
        }
        // A deletion is committable only if HEAD has the file; otherwise it is a ghost.
        if (await existsInHead(git, p)) committable.push(p)
        continue
      }
      try {
        await git.add(['--', literalPathspec(p)])
      } catch (err) {
        if (String(err).includes('ignored by one of your .gitignore files')) {
          await git.add(['--force', '--', literalPathspec(p)])
        } else {
          throw err
        }
      }
      committable.push(p)
    }
    // `--only` commits exactly the selection, whatever else gets staged meanwhile. Git refuses
    // it mid-merge/cherry-pick and for a case-only rename; those take the whole index, which
    // must then hold nothing unselected.
    const wholeIndex = (await mustCommitWholeIndex(git)) || hasCaseOnlyRename(committable)
    if (committable.length === 0 && !options.amend && !wholeIndex) {
      throw new Error('Nothing to commit: none of the selected files has changes.')
    }
    if (wholeIndex) {
      const extra = await stagedOutsideSelection(git, safePaths)
      if (extra.length > 0) {
        throw new Error(
          `This commit (a merge, cherry-pick or case-only rename) takes every staged change, and these are staged but not selected: ${extra.slice(0, 3).join(', ')}${extra.length > 3 ? ', …' : ''}. Select or unstage them first.`
        )
      }
    }
    const commitArgs = ['commit', '-m', message]
    if (options.amend) commitArgs.push('--amend')
    if (options.signoff) commitArgs.push('--signoff')
    if (!wholeIndex) commitArgs.push('--only', '--', ...committable.map(literalPathspec))
    const headBefore = await headId(git)
    // simple-git resolves when git exits non-zero with nothing on stderr ("nothing to commit"
    // is on stdout) and rejects when anything else wrote to stderr, so check HEAD either way.
    // An amend can reproduce the same id; skip it.
    const failure = await git.raw(commitArgs).then(
      () => null,
      (error: unknown) => error
    )
    const unchanged = !options.amend && (await headId(git)) === headBefore
    if (failure !== null && !(unchanged && isNothingToCommit(failure))) throw failure
    if (unchanged) throw new Error('Nothing was committed. The selected changes are still staged.')
    if (push) {
      await git.push()
    }
  })
}

// ─── Discard ──────────────────────────────────────────────────────────────

export async function discardFile(cwd: string, filePath: string): Promise<void> {
  const safePath = assertSafeGitPathspec(filePath)
  return withGitLock(cwd, async () => {
    await simpleGit({ baseDir: cwd }).checkout(['--', literalPathspec(safePath)])
  })
}

// ─── Remote sync ──────────────────────────────────────────────────────────

export async function syncRemote(cwd: string, action: GitSyncAction): Promise<GitSyncResult> {
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    try {
      let output = ''
      if (action === 'fetch') {
        output = await git.fetch().then(() => 'Fetched remote refs.')
      } else if (action === 'pull') {
        output = await git.pull().then(() => 'Pulled current branch.')
      } else if (action === 'pull-rebase') {
        output = await git.pull(['--rebase']).then(() => 'Pulled current branch with rebase.')
      } else {
        output = await git.push().then(() => 'Pushed current branch.')
      }
      return { ok: true, action, output: output.trim() || `${action} completed.` }
    } catch (error) {
      return {
        ok: false,
        action,
        output: error instanceof Error ? error.message : String(error),
      }
    }
  })
}

// ─── Create branch ─────────────────────────────────────────────────────────

export async function createBranch(
  cwd: string,
  name: string
): Promise<{ ok: boolean; name: string; output: string }> {
  const safeName = assertSafeBranchName(name)
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    try {
      // Check if branch already exists
      const existing = await git.branch(['--list', safeName, '--no-color'])
      if (existing.all.length > 0) {
        return { ok: false, name: safeName, output: `Branch "${safeName}" already exists.` }
      }

      const output = await git.raw(['branch', safeName])
      return { ok: true, name: safeName, output: output.trim() || `Created branch "${safeName}".` }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, name: safeName, output: msg }
    }
  })
}

// ─── Stash operations ────────────────────────────────────────────────────────

export async function stashApply(
  cwd: string,
  index: number
): Promise<{ ok: boolean; output: string }> {
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    try {
      const output = await git.raw(['stash', 'apply', `stash@{${index}}`])
      return { ok: true, output: output.trim() || `Applied stash@{${index}}.` }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, output: msg }
    }
  })
}

export async function stashPop(
  cwd: string,
  index: number
): Promise<{ ok: boolean; output: string }> {
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    try {
      const output = await git.raw(['stash', 'pop', `stash@{${index}}`])
      return { ok: true, output: output.trim() || `Popped stash@{${index}}.` }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, output: msg }
    }
  })
}

export async function stashDrop(
  cwd: string,
  index: number
): Promise<{ ok: boolean; output: string }> {
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    try {
      const output = await git.raw(['stash', 'drop', `stash@{${index}}`])
      return { ok: true, output: output.trim() || `Dropped stash@{${index}}.` }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, output: msg }
    }
  })
}

// ─── Hunk-level operations live in gitHunkMutations.ts ────────────────────

export { revertHunk, stageHunk, unstageHunk, type HunkActionResult } from './gitHunkMutations'

function isNothingToCommit(error: unknown): boolean {
  return (
    error instanceof Error &&
    /nothing to commit|nothing added to commit|no changes added to commit/.test(error.message)
  )
}
