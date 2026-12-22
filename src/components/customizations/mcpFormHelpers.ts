export function parseKeyValueLines(
  raw: string,
  separator: '=' | ':'
): { ok: true; record?: Record<string, string> } | { ok: false; error: string } {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length === 0) return { ok: true }
  const record: Record<string, string> = {}
  for (const line of lines) {
    const idx = line.indexOf(separator)
    if (idx <= 0) {
      return {
        ok: false,
        error:
          separator === '='
            ? 'Each environment variable must use KEY=VALUE format.'
            : 'Each HTTP header must use Header-Name: value format.',
      }
    }
    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim()
    if (!key) {
      return { ok: false, error: 'Keys cannot be empty.' }
    }
    record[key] = value
  }
  return { ok: true, record }
}
