/**
 * Curated default developer-registry allowlist for the Phase 2C local HTTP/CONNECT
 * egress proxy (`policy.sandbox_network_egress`). Shared between Electron main
 * (policy evaluation) and the renderer (read-only inspection in Settings).
 *
 * Users can override any built-in host with an explicit `network_host` Deny rule
 * or extend the allowlist with explicit `Allow` rules (exact host or `*.domain`).
 */

export const CURATED_EGRESS_ALLOWLIST: readonly string[] = [
  'registry.npmjs.org',
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'raw.githubusercontent.com',
  'codeload.github.com',
  'pypi.org',
  'files.pythonhosted.org',
  'crates.io',
  'index.crates.io',
  'static.crates.io',
  'proxy.golang.org',
  'sum.golang.org',
  'storage.googleapis.com',
] as const

export const CURATED_EGRESS_ALLOWLIST_SET: ReadonlySet<string> = new Set(CURATED_EGRESS_ALLOWLIST)
