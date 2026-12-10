const RAW_TIMESTAMP_TITLE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}(?:-\d{2})?(?:[_-][A-Za-z0-9-]+)?$/
const LEADING_XML_WRAPPER_RE =
  /^(?:<(?:workbench_context|file|skill)\b[^>]*>[\s\S]*?<\/(?:workbench_context|file|skill)>\s*)+/i
const LEADING_TEMP_PATH_RE =
  /^(?:(?:\/private)?\/(?:var\/folders|tmp)\/\S+|(?:[A-Za-z]:)?\\Users\\[^\\]+\\AppData\\Local\\Temp\\\S+)\s*/

/**
 * Strip injected context tags and OS temp file paths (such as macOS screenshot
 * paths under `/var/folders/...`) from session titles while preserving normal
 * prompts and workspace-relative paths.
 */
export function sanitizeSessionTitle(raw?: string | null): string | null {
  let text = (raw ?? '').trim()
  if (!text) return null
  text = text.replace(LEADING_XML_WRAPPER_RE, '').trim()
  while (LEADING_TEMP_PATH_RE.test(text)) {
    text = text.replace(LEADING_TEMP_PATH_RE, '').trim()
  }
  if (!text || text === 'session' || RAW_TIMESTAMP_TITLE_RE.test(text)) return null
  return text
}

/**
 * Format a session tab title cleanly so raw ISO timestamp filenames
 * (e.g. `2026-12-07T17-14-43_abc123`) or temp paths never leak into the TopBar.
 */
export function formatSessionTabTitle(raw?: string | null): string {
  return sanitizeSessionTitle(raw) ?? 'New session'
}
