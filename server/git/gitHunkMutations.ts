/**
 * Hunk-level git mutations (stage / unstage / revert one hunk) via `git apply`.
 *
 * Hunk patches carry workspace-relative headers (diffs use `--relative`). `git apply` reads patch
 * paths from the repo root and silently skips ones outside the cwd, so subfolder workspaces pass
 * `--directory=<prefix>` (#217). Each op also verifies it changed something, so a skipped patch
 * reports failure instead of success.
 */

import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import simpleGit, { type SimpleGit } from 'simple-git'
import { assertSafeGitPathspec, literalPathspec } from './gitInternal'
import { withGitLock } from './gitLock'
import { getWorkspacePrefix } from './gitPrefix'

export interface HunkActionResult {
  ok: boolean
  filePath: string
  output: string
}

type Target = 'index' | 'working'

/** Fingerprint of the side a hunk op changes: the index entry or the working file. */
async function snapshot(cwd: string, git: SimpleGit, filePath: string, target: Target) {
  if (target === 'index') {
    return git.raw(['ls-files', '-s', '--', literalPathspec(filePath)])
  }
  try {
    return createHash('sha256')
      .update(fs.readFileSync(path.join(cwd, filePath)))
      .digest('hex')
  } catch {
    return 'missing'
  }
}

async function applyHunk(
  cwd: string,
  filePath: string,
  hunkPatch: string,
  flags: string[],
  target: Target,
  verb: string
): Promise<HunkActionResult> {
  const safePath = assertSafeGitPathspec(filePath)
  return withGitLock(cwd, async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-hunk-'))
    const tmpFile = path.join(tmpDir, 'hunk.patch')
    try {
      // Split hunks (renderer splitRawPatch) end without a newline except the last one, and
      // `git apply` rejects that as a corrupt patch.
      fs.writeFileSync(tmpFile, hunkPatch.endsWith('\n') ? hunkPatch : `${hunkPatch}\n`, 'utf-8')
      const git = simpleGit({ baseDir: cwd })
      const prefix = await getWorkspacePrefix(git)
      const before = await snapshot(cwd, git, safePath, target)
      const directory = prefix ? [`--directory=${prefix}`] : []
      const output = await git.raw(['apply', ...flags, ...directory, tmpFile])
      if ((await snapshot(cwd, git, safePath, target)) === before) {
        return { ok: false, filePath, output: `Patch did not change ${filePath}.` }
      }
      return { ok: true, filePath, output: output.trim() || `${verb} hunk in ${filePath}.` }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return { ok: false, filePath, output: msg }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
}

/** Stage a single hunk: `git apply --cached <hunk-patch>` */
export const stageHunk = (cwd: string, filePath: string, hunkPatch: string) =>
  applyHunk(cwd, filePath, hunkPatch, ['--cached'], 'index', 'Staged')

/** Unstage a single hunk: `git apply --cached --reverse <hunk-patch>` */
export const unstageHunk = (cwd: string, filePath: string, hunkPatch: string) =>
  applyHunk(cwd, filePath, hunkPatch, ['--cached', '--reverse'], 'index', 'Unstaged')

/** Revert a single hunk from the working tree: `git apply --reverse <hunk-patch>` */
export const revertHunk = (cwd: string, filePath: string, hunkPatch: string) =>
  applyHunk(cwd, filePath, hunkPatch, ['--reverse'], 'working', 'Reverted')
