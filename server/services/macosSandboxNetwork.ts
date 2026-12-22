/**
 * macOS Seatbelt (SBPL) network confinement rules and child proxy environment
 * builder for Phase 2C.
 *
 * Verified empirically on macOS 15:
 * - Seatbelt network address predicates accept only `*` or `localhost` (not `127.0.0.1`).
 * - `(remote tcp4 "localhost:<port>")` permits IPv4 TCP only to `127.0.0.1:<port>` while
 *   blocking `[::1]` (even on the same port), UDP, other loopback ports, direct DNS, and
 *   `/var/run/mDNSResponder`.
 * - Scoped `unix-socket` rules restricted to `canonicalTmpDir` keep `node` IPC/workers,
 *   `git`, and `python3` functional while denying `$SSH_AUTH_SOCK` and `/var/run/docker.sock`.
 */

function escapeSbpl(value: string): string {
  const trimmed = value.length > 1 ? value.replace(/\/+$/, '') : value
  return trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function buildMacosNetworkSandboxRules(
  proxyPort: number,
  canonicalTmpDir: string
): string[] {
  if (!Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65535) {
    throw new Error(`Invalid macOS network sandbox proxy port: ${String(proxyPort)}`)
  }
  const escapedTmp = escapeSbpl(canonicalTmpDir)
  if (!escapedTmp || escapedTmp === '/') {
    throw new Error('Refusing to emit unix-socket Seatbelt rule for root or empty temp dir')
  }
  return [
    '(deny network-outbound)',
    '(deny network-inbound)',
    '(deny network-bind)',
    `(allow network-outbound (remote tcp4 "localhost:${proxyPort}"))`,
    `(allow network-bind (local unix-socket (subpath "${escapedTmp}")))`,
    `(allow network-inbound (local unix-socket (subpath "${escapedTmp}")))`,
    `(allow network-outbound (remote unix-socket (subpath "${escapedTmp}")))`,
  ]
}

export function buildEgressProxyChildEnv(port: number, token: string): Record<string, string> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid egress proxy port: ${String(port)}`)
  }
  if (!/^[a-f0-9]{16,}$/i.test(token)) {
    throw new Error('Invalid egress proxy auth token')
  }
  const proxyUrl = `http://openpi:${token}@127.0.0.1:${port}`
  return {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    // Enable Node 24+ built-in fetch() proxy routing without breaking older Node versions.
    NODE_USE_ENV_PROXY: '1',
    NO_PROXY: '',
    no_proxy: '',
    ALL_PROXY: '',
    all_proxy: '',
    npm_config_proxy: '',
    npm_config_https_proxy: '',
    npm_config_noproxy: '',
  }
}
