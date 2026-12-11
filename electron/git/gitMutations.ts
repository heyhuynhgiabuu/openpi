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
import * as os from 'node:os'
import * as path from 'node:path'
import simpleGit from 'simple-git'
import type { GitSyncAction, GitSyncResult } from '../../src/lib/ipc'
import { assertSafeGitPathspec, literalPathspec } from './gitInternal'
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
    // Stage each file explicitly — never use `git add .`
    for (const p of safePaths) {
      const existsOnDisk = fs.existsSync(path.join(cwd, p))
      if (!existsOnDisk) {
        try {
          await git.rm(['--cached', '--', literalPathspec(p)])
        } catch {
          /* ghost — not in index, skip */
        }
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
    }
    const commitArgs = ['commit', '-m', message]
    if (options.amend) commitArgs.push('--amend')
    if (options.signoff) commitArgs.push('--signoff')
    await git.raw(commitArgs)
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

// ─── Phase 3: Hunk-level operations ───────────────────────────────────────

export interface HunkActionResult {
  ok: boolean
  filePath: string
  output: string
}

/**
 * Write a hunk patch to a temp file and run `git apply` with the given flags.
 * Returns stdout/stderr on success, throws on failure.
 */
async function applyHunkPatch(
  cwd: string,
  patchText: string,
  extraArgs: string[] = []
): Promise<string> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-hunk-'))
  const tmpFile = path.join(tmpDir, 'hunk.patch')
  fs.writeFileSync(tmpFile, patchText, 'utf-8')
  try {
    const git = simpleGit({ baseDir: cwd })
    return await git.raw(['apply', ...extraArgs, tmpFile])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

/** Stage a single hunk: `git apply --cached <hunk-patch>` */
export async function stageHunk(
  cwd: string,
  filePath: string,
  hunkPatch: string
): Promise<HunkActionResult> {
  return withGitLock(cwd, async () => {
    try {
      const output = await applyHunkPatch(cwd, hunkPatch, ['--cached'])
      return { ok: true, filePath, output: output.trim() || `Staged hunk in ${filePath}.` }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, filePath, output: msg }
    }
  })
}

/** Unstage a single hunk: `git apply --cached --reverse <hunk-patch>` */
export async function unstageHunk(
  cwd: string,
  filePath: string,
  hunkPatch: string
): Promise<HunkActionResult> {
  return withGitLock(cwd, async () => {
    try {
      const output = await applyHunkPatch(cwd, hunkPatch, ['--cached', '--reverse'])
      return { ok: true, filePath, output: output.trim() || `Unstaged hunk in ${filePath}.` }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, filePath, output: msg }
    }
  })
}

/** Revert a single hunk from the working tree: `git apply --reverse <hunk-patch>` */
export async function revertHunk(
  cwd: string,
  filePath: string,
  hunkPatch: string
): Promise<HunkActionResult> {
  return withGitLock(cwd, async () => {
    try {
      const output = await applyHunkPatch(cwd, hunkPatch, ['--reverse'])
      return { ok: true, filePath, output: output.trim() || `Reverted hunk in ${filePath}.` }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, filePath, output: msg }
    }
  })
}
