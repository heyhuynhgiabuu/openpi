/**
 * `git diff --numstat`/`diffSummary` names a rename as one entry, `old => new`, or with the
 * shared directory factored out, `src/{a.ts => b.ts}`. The panel keys those counts by the
 * file's path, which is always the destination.
 */
export function numstatDestination(file: string): string {
  const brace = file.match(/^(.*)\{(.*) => (.*)\}(.*)$/)
  if (brace) {
    const [, before = '', , after = '', tail = ''] = brace
    return `${before}${after}${tail}`.replace(/\/{2,}/g, '/')
  }
  const arrow = file.lastIndexOf(' => ')
  return arrow >= 0 ? file.slice(arrow + 4) : file
}

/** Both sides of a summary entry, so a caller can name the source as well as the destination. */
export function numstatPaths(file: string): { from?: string; to: string } {
  const brace = file.match(/^(.*)\{(.*) => (.*)\}(.*)$/)
  if (brace) {
    const [, before = '', from = '', after = '', tail = ''] = brace
    const join = (middle: string) => `${before}${middle}${tail}`.replace(/\/{2,}/g, '/')
    return { from: join(from), to: join(after) }
  }
  const arrow = file.lastIndexOf(' => ')
  if (arrow < 0) return { to: file }
  return { from: file.slice(0, arrow), to: file.slice(arrow + 4) }
}
