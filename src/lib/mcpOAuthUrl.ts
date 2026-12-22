/**
 * Pure OAuth authorization URL safety validator shared by main, daemon, and renderer.
 * Zero `electron` or Node built-in imports.
 */
export function isSafeOAuthAuthorizationUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.username || parsed.password) return false
    if (parsed.protocol === 'https:') return true
    if (parsed.protocol === 'http:') {
      return (
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '::1' ||
        parsed.hostname === '[::1]'
      )
    }
    return false
  } catch {
    return false
  }
}
