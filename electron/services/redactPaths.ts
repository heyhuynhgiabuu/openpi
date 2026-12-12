/** A path to hide in a diagnostics bundle and the placeholder that replaces it. */
export interface PathReplacement {
  from: string
  to: string
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What may follow a redacted path: a separator, whitespace, a quote or closing punctuation. */
const END_CHARS = '\\\\/\\s"\'`,;:)\\]}>'
/**
 * A match must end a path segment. Anything else after it (`é`, `@`, `-`, a letter) means a
 * longer name such as `/Users/mexico` or `/tmp/project@old`. A `.` ends it only when it ends
 * the text too (`in /Users/me.`), so `/Users/me.txt` is left alone.
 */
const SEGMENT_END = `(?=$|[${END_CHARS}]|\\.(?=$|\\.|[${END_CHARS}]))`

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
  const trimmed = (from: string): string => from.replace(windows ? /[\\/]+$/ : /\/+$/, '')
  // A root (`/`, `C:\`) trims to nothing: it would match everywhere, so it is not redacted.
  const usable = replacements
    .filter((r) => trimmed(r.from).length > 0 && !/^[A-Za-z]:$/.test(trimmed(r.from)))
    .sort((a, b) => b.from.length - a.from.length)
  if (usable.length === 0) return null
  const sourceOf = (from: string): string =>
    windows
      ? trimmed(from)
          .split(/[\\/]+/)
          .map(escapeRegExp)
          .join('[\\\\/]+')
      : escapeRegExp(trimmed(from))
  const sources = usable.map((r) => `${sourceOf(r.from)}${SEGMENT_END}`)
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
export function redactPaths(
  value: unknown,
  replacements: PathReplacement[],
  platform: NodeJS.Platform = process.platform
): unknown {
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
  // Keys and strings change, so the caller re-validates the result against its schema.
  return walk(value)
}
