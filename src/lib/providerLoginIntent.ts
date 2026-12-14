/**
 * providerLoginIntent.ts — a one-shot "open the provider modal and start
 * OAuth login for this provider" request. Any surface (e.g. the expired-auth
 * error card) calls `requestProviderLogin`; the document event opens the
 * Connect Provider modal, which takes the pending intent on mount and starts
 * the login flow itself — the login event stream only has a listener while
 * that modal is mounted.
 *
 * Not a signal: the intent is consumed once, not observed.
 */
let pendingProvider: string | null = null

export function requestProviderLogin(providerId: string): void {
  pendingProvider = providerId
  document.dispatchEvent(new CustomEvent('openpi:connect-provider'))
}

/** Consume the pending intent (returns null when none was requested). */
export function takeProviderLoginIntent(): string | null {
  const pending = pendingProvider
  pendingProvider = null
  return pending
}
