const RAW_TIMESTAMP_TITLE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}(?:-\d{2})?(?:[_-][A-Za-z0-9-]+)?$/

/**
 * Format a session tab title cleanly so raw ISO timestamp filenames
 * (e.g. `2026-12-07T17-14-43_abc123`) never leak into the TopBar before the first prompt.
 */
export function formatSessionTabTitle(raw?: string | null): string {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed || trimmed === 'session' || RAW_TIMESTAMP_TITLE_RE.test(trimmed)) {
    return 'New session'
  }
  return trimmed
}
