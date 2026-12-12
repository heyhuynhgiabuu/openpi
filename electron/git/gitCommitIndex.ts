import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import * as path from 'node:path'
import simpleGit from 'simple-git'
import { literalPathspec } from './gitInternal'

type Git = ReturnType<typeof simpleGit>

/**
 * Selected paths whose index entry differs from HEAD: a file, or some of its hunks, that the
 * user staged. A commit takes that staged content, as `git commit` would; re-adding the file
 * would sweep in the hunks left unstaged (#262). Paths are relative to the git cwd.
 */
export async function stagedAmong(git: Git, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const out = await git.raw([
    'diff',
    '--cached',
    '--name-only',
    '--no-renames',
    '--relative',
    // Not `U`: an unmerged path (say after a conflicting stash pop) has no single staged
    // version, so it is added from disk like before, which is how its resolution gets in.
    '--diff-filter=ACDMT',
    '-z',
    '--',
    ...paths.map(literalPathspec),
  ])
  return new Set(out.split('\0').filter(Boolean))
}

export async function headId(git: Git): Promise<string> {
  // An unborn branch has no HEAD yet: empty, so its first commit still counts as a change.
  return (await git.raw(['rev-parse', '--quiet', '--verify', 'HEAD']).catch(() => '')).trim()
}

export async function existsInHead(git: Git, filePath: string): Promise<boolean> {
  try {
    // `./` resolves the path against cwd, like the pathspecs, even in a subfolder.
    await git.raw(['cat-file', '-e', `HEAD:./${filePath}`])
    return true
  } catch {
    return false
  }
}

/**
 * Setting `env()` makes simple-git vet every variable, and it refuses ones like PAGER, EDITOR or
 * GIT_CONFIG_GLOBAL. This env is OpenPi's own, which git inherits unvetted on every other call,
 * and dropping GIT_CONFIG_* would change the commit's identity or signing. So allow exactly the
 * env-variable categories; argument checks stay on, and the arguments here are fixed.
 */
const INHERITED_ENV_ALLOWANCES = {
  allowUnsafeAskPass: true,
  allowUnsafeConfigEnvCount: true,
  allowUnsafeConfigPaths: true,
  allowUnsafeDiffExternal: true,
  allowUnsafeEditor: true,
  allowUnsafeGitProxy: true,
  allowUnsafePager: true,
  allowUnsafeSshCommand: true,
  allowUnsafeTemplateDir: true,
} as const

/** Git's one-line path output minus its line ending; `trim()` would eat a trailing space. */
function gitLine(out: string): string {
  return out.replace(/\r?\n$/, '')
}

interface IndexEntry {
  info: string
  file: string
}

async function indexEntries(git: Git, paths: string[]): Promise<IndexEntry[]> {
  // No pathspec would list the whole index, sweeping every staged file into the commit.
  if (paths.length === 0) return []
  // `<mode> <object> <stage>\t<path>`. Pathspecs are cwd-relative; the output is repo-root
  // relative (`--full-name`), which is what `update-index --cacheinfo` expects.
  const out = await git.raw([
    'ls-files',
    '-s',
    '-z',
    '--full-name',
    '--',
    ...paths.map(literalPathspec),
  ])
  const entries: IndexEntry[] = []
  for (const record of out.split('\0')) {
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const [mode, object, stage] = record.slice(0, tab).split(' ')
    const file = record.slice(tab + 1)
    // Never pick one side of a conflict: `--cacheinfo` would silently commit it.
    if (stage !== '0') throw new Error(`Resolve the conflict in ${file} before committing it.`)
    if (mode && object) entries.push({ info: `${mode},${object}`, file })
  }
  return entries
}

/**
 * Commit exactly the index content of `paths` on top of HEAD (or HEAD's tree for an amend),
 * through a temporary index. Staged entries outside `paths` stay staged and out of the commit,
 * and the real index already holds the committed content for `paths`. `git commit --only`
 * cannot do this: it takes the working-tree content of the paths it is given.
 */
export async function commitFromIndex(
  git: Git,
  cwd: string,
  paths: string[],
  commitArgs: string[]
): Promise<void> {
  const gitPath = gitLine(
    await git.raw(['rev-parse', '--git-path', `openpi-commit-${randomUUID()}.index`])
  )
  const tempIndex = path.resolve(cwd, gitPath)
  const top = gitLine(await git.raw(['rev-parse', '--show-toplevel']))
  // Pathspecs are cwd-relative, so query from cwd; update the temp index from the top.
  const inCwd = simpleGit({ baseDir: cwd, unsafe: INHERITED_ENV_ALLOWANCES }).env({
    ...process.env,
    GIT_INDEX_FILE: tempIndex,
  })
  const temp = simpleGit({ baseDir: top, unsafe: INHERITED_ENV_ALLOWANCES }).env({
    ...process.env,
    GIT_INDEX_FILE: tempIndex,
  })
  try {
    await temp.raw((await headId(git)) ? ['read-tree', 'HEAD'] : ['read-tree', '--empty'])
    const wanted = await indexEntries(git, paths)
    const kept = new Set(wanted.map((entry) => entry.file))
    const gone = (await indexEntries(inCwd, paths)).filter((entry) => !kept.has(entry.file))
    if (gone.length > 0) {
      await temp.raw(['update-index', '--force-remove', '--', ...gone.map((entry) => entry.file)])
    }
    if (wanted.length > 0) {
      const cacheinfo = wanted.flatMap((entry) => ['--cacheinfo', `${entry.info},${entry.file}`])
      // `--replace`: a selected `d/e` may replace a file `d` from HEAD, as `git add` allows.
      await temp.raw(['update-index', '--add', '--replace', ...cacheinfo])
    }
    await temp.raw(commitArgs)
  } finally {
    rmSync(tempIndex, { force: true })
    rmSync(`${tempIndex}.lock`, { force: true })
  }
}
