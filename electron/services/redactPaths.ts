/** A path to hide in a diagnostics bundle and the placeholder that replaces it. */
export interface PathReplacement {
  from: string
  to: string
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Builds one matcher for all replacements, longest first so `~/x/agent` wins over `~`.
 * On Windows paths are case-insensitive and accept either separator, so `C:\Users\Me`,
 * `c:/users/me` and `C:\USERS\ME\x` all match `C:\Users\Me`.
 */
function buildMatcher(
  replacements: PathReplacement[],
  platform: NodeJS.Platform
): { pattern: RegExp; lookup: (match: string) => string } | null {
  const windows = platform === 'win32'
  const usable = replacements
    .filter((r) => r.from.length > 0)
    .sort((a, b) => b.from.length - a.from.length)
  if (usable.length === 0) return null
  const sourceOf = (from: string): string =>
    windows
      ? from
          .replace(/[\\/]+$/, '')
          .split(/[\\/]+/)
          .map(escapeRegExp)
          .join('[\\\\/]+')
      : escapeRegExp(from.replace(/\/+$/, ''))
  // Only whole path segments: `/Users/me` must not eat the front of `/Users/mexico` or
  // `/Users/me.txt`, yet a path that ends a sentence (`in /Users/me.`) must still be redacted.
  const sources = usable.map((r) => `${sourceOf(r.from)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9_-])`)
  const pattern = new RegExp(sources.map((s) => `(${s})`).join('|'), windows ? 'gi' : 'g')
  const lookup = (match: string): string => {
    for (let i = 0; i < sources.length; i += 1) {
      if (new RegExp(`^(?:${sources[i]})$`, windows ? 'i' : '').test(match)) {
        return usable[i]?.to ?? match
      }
    }
    return match
  }
  return { pattern, lookup }
}

/**
 * Replaces local paths inside every string (values and keys) of a JSON-like value. Works on
 * the strings themselves, never on a serialized form, where `\` would appear as `\\`.
 */
export function redactPaths<T>(
  value: T,
  replacements: PathReplacement[],
  platform: NodeJS.Platform = process.platform
): T {
  const matcher = buildMatcher(replacements, platform)
  if (!matcher) return value
  const replaceIn = (text: string): string =>
    text.replace(matcher.pattern, (match) => matcher.lookup(match))
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return replaceIn(node)
    if (Array.isArray(node)) return node.map(walk)
    if (node !== null && typeof node === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, child] of Object.entries(node)) out[replaceIn(key)] = walk(child)
      return out
    }
    return node
  }
  // SAFETY: walk keeps the shape of a JSON-like value and only rewrites string contents.
  return walk(value) as T
}
