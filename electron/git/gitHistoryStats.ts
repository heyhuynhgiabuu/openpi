/** Per-commit insertion/deletion totals for the Git History list. */

import type { SimpleGit } from 'simple-git'

const RECORD = '\x1e'

function formatStats(added: number, removed: number): string {
  return `${added} insertion${added !== 1 ? 's' : ''}(+), ${removed} deletion${removed !== 1 ? 's' : ''}(-)`
}

/**
 * Parse `git log --numstat --format=%x1e%H` output into summed stats per commit. Binary files
 * (`-\t-`) count as zero; commits with no numstat lines (merges) are omitted.
 */
export function parseNumstatByCommit(output: string): Map<string, string> {
  const stats = new Map<string, string>()
  for (const record of output.split(RECORD)) {
    const [hashLine, ...lines] = record.split('\n')
    const hash = hashLine?.trim()
    if (!hash) continue
    let added = 0
    let removed = 0
    let files = 0
    for (const line of lines) {
      const [a, r, file] = line.split('\t')
      if (a === undefined || r === undefined || !file) continue
      added += Number(a) || 0
      removed += Number(r) || 0
      files += 1
    }
    if (files > 0) stats.set(hash, formatStats(added, removed))
  }
  return stats
}

/**
 * One `git log --no-walk` call: each hash is its own revision (root commits included, unlike a
 * multi-hash `diff-tree`, which treats extra hashes as pathspecs).
 */
export async function getCommitStats(
  git: SimpleGit,
  hashes: readonly string[]
): Promise<Map<string, string>> {
  if (hashes.length === 0) return new Map()
  const output = await git.raw([
    'log',
    '--no-walk=unsorted',
    '--no-color',
    '--no-renames',
    '--no-relative',
    '--no-show-signature',
    '--numstat',
    `--format=${RECORD}%H`,
    ...hashes,
    '--',
  ])
  return parseNumstatByCommit(output)
}
