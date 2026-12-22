/**
 * gitRef — single owner for validating renderer-supplied Git refs.
 *
 * Refs reach `git` as positional args, so anything starting with `-` would be
 * parsed as an option (e.g. `--output=<path>` writes an arbitrary file).
 */

export function sanitizeGitRef(ref: string): string | null {
  if (
    !ref ||
    ref.startsWith('-') ||
    ref.startsWith('/') ||
    ref.endsWith('/') ||
    ref.endsWith('.')
  ) {
    return null
  }
  if (
    ref.includes('..') ||
    ref.includes('@{') ||
    ref.includes('//') ||
    ref.endsWith('.lock') ||
    /[\s:\\~^?*[\]]/.test(ref)
  ) {
    return null
  }
  for (let i = 0; i < ref.length; i += 1) {
    const code = ref.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return null
  }
  return ref
}

/** Throwing variant for local Git host mutations and diffs. */
export function assertSafeBranchName(name: string): string {
  const safe = sanitizeGitRef(name)
  if (safe === null) throw new Error(`Invalid branch name: ${JSON.stringify(name)}`)
  return safe
}

const COMMIT_HASH_RE = /^[0-9a-f]{4,64}$/i

export function assertCommitHash(hash: string): string {
  if (!COMMIT_HASH_RE.test(hash)) throw new Error(`Invalid commit hash: ${JSON.stringify(hash)}`)
  return hash
}
