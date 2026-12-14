/**
 * Loopback URLs open in the in-app Browser tab instead of the system browser:
 * the dev server the agent just started is exactly what the user wants to
 * inspect. Anything else (or a click no mounted preview handled) falls back
 * to `openExternal`.
 */

export const OPEN_BROWSER_URL_EVENT = 'openpi:open-browser-url'

export function isLoopbackHttpUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  const host = url.hostname.toLowerCase()
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]'
  )
}

/**
 * Ask a mounted preview-tab manager to open `url` in the Browser tab.
 * Returns true when the event was handled (preventDefault), false when no
 * listener is around and the caller should fall back to the system browser.
 */
export function requestOpenInBrowserTab(url: string): boolean {
  const event = new CustomEvent<string>(OPEN_BROWSER_URL_EVENT, {
    detail: url,
    cancelable: true,
  })
  document.dispatchEvent(event)
  return event.defaultPrevented
}
