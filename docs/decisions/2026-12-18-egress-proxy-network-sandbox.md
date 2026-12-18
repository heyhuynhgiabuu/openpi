# Phase 2C: Local HTTP/CONNECT Egress Proxy & macOS Seatbelt Network Lock

- **Date:** 2026-12-18
- **Status:** Accepted (Option A — 2026-12-18, Issue #415)
- **Related:** `AGENTS.md`, `ROADMAP.md`, `docs/decisions/2026-12-15-permission-modes.md`, `electron/services/macosSandbox.ts`, `electron/services/macosSandboxNetwork.ts`, `electron/services/egressProxy.ts`, `electron/services/egressPolicy.ts`, `electron/pi/durable/sandboxedEnv.ts`, `electron/services/networkProxy.ts`

---

## Context

Phase 2A (`SandboxedExecutionEnv` in `electron/pi/durable/sandboxedEnv.ts` + `electron/services/macosSandbox.ts`) wraps every local agent `ExecutionEnv.exec` call on macOS inside `/usr/bin/sandbox-exec` (Seatbelt) to enforce filesystem write confinement and read denies on secret paths (`~/.ssh`, `~/.aws`, `.env`, `userData`, `.git`).

However, `electron/services/macosSandbox.ts:216` begins with `(allow default)` and places **zero restrictions on `network-outbound`**:
- Any prompt-injected `bash` command in `Scoped` or `YOLO` mode can read source code inside the workspace and exfiltrate it via `node -e`, `python3 -c`, `curl`, or raw sockets — bypassing string-based regex tripwires in `electron/services/highRisk.ts`.
- Cloud metadata endpoints (`169.254.169.254`), private RFC1918 LAN hosts, and local desktop services (including OpenPi's own Remote PWA server or local MCP servers) are reachable from sandboxed child processes.
- Meanwhile, non-`darwin` platforms (`electron/pi/durable/sandboxedEnv.ts:81-83`) currently bypass OS sandboxing completely (tracked separately as Phase 2B Linux `bwrap`/Landlock).

---

## Proposed Architecture

1. **Loopback HTTP/CONNECT Egress Proxy in Electron Main (`electron/services/egressProxy.ts`):**
   - Binds exclusively to `127.0.0.1` on an ephemeral port (`0`), authenticated per-session or scoped per conversation via a short-lived `Proxy-Authorization` bearer token so unrelated local processes cannot abuse it.
   - Handles both plain HTTP proxy requests and HTTPS `CONNECT host:port` tunnels.
   - **Hard socket-level SSRF & metadata denies (locked in all modes, including `YOLO`):** resolves DNS in Electron main before opening the upstream socket (preventing DNS rebinding) and rejects `169.254.0.0/16` (cloud IMDS), `127.0.0.0/8`, `::1`, `fc00::/7`, `fe80::/10`, RFC1918 (`10/8`, `172.16/12`, `192.168/16`), and OpenPi's own bound loopback ports (Remote PWA / local MCP servers) unless explicitly allowlisted by host:port.
   - **Upstream proxy chaining:** honors the user's configured OS/corporate proxy (`electron/services/networkProxy.ts`) when dialing allowed external hosts.
2. **macOS Seatbelt Profile Tightening (`electron/services/macosSandbox.ts`):**
   - When network egress confinement is active for a command:
     - Emit `(deny network-outbound)` (and deny `network-inbound` / `network-bind` unless local dev testing is explicitly enabled).
     - Emit `(allow network-outbound (remote ip "localhost:<proxyPort>"))` (only the ephemeral main-process egress proxy port) plus `(allow network-outbound (literal "/var/run/mDNSResponder"))` only if needed, or resolve DNS exclusively through the proxy so DNS tunneling is blocked too.
   - Inject `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` (and lowercase variants) pointing to `http://127.0.0.1:<proxyPort>` into the sandboxed child environment.
3. **Policy & UX Integration (`permission_rules` + `parkAtGate`):**
   - Extend `permission_rules` with a `network_host` category (`Allow` / `Ask` / `Deny`, matching existing `browser_url` / `mcp_tool` semantics: `Deny` > `Ask` > `Allow` > default).
   - Unknown hosts either fail closed with an actionable `403` message telling the agent/user which host was blocked, or (in interactive mode) pause via durable `parkAtGate` so the user can approve `Allow once`, `Allow for conversation`, or `Always allow`.

---

## Trade-offs & Known Caveats

Locking `(deny network-outbound)` at the macOS kernel level has real workflow consequences that require an explicit product call before implementation:
1. **`git push` / `git fetch` over SSH (`git@github.com:...`)**: SSH uses raw TCP port 22 and ignores `HTTP_PROXY`. Under `(deny network-outbound)`, agent-run `git fetch`/`push` over SSH fails unless the user switches remotes to HTTPS, runs `git` in the human PTY terminal (which is intentionally not sandboxed), or enables a `ProxyCommand` over HTTP `CONNECT`.
2. **Non-HTTP TCP tools & local dev servers**: Tools like `psql`, `redis-cli`, `docker`, or `curl http://localhost:3000` (hitting a user's own dev server) fail if loopback/TCP is denied without an explicit local-port allowlist.
3. **Prompt fatigue on package managers**: `npm install`, `cargo fetch`, `pip install`, or `go mod download` hit registries + CDN redirects (`registry.npmjs.org`, `objects.githubusercontent.com`, `files.pythonhosted.org`). Without a curated default allowlist or clear opt-in, interactive prompts become noisy.

---

## Options for Owner Decision

| Option | Default Behavior | Pros | Cons |
|---|---|---|---|
| **Option A (Recommended)** | **Opt-in toggle** in `Settings → General → Permissions` (`Sandbox agent network egress`, default `off` initially) + curated dev-registry allowlist (`registry.npmjs.org`, `github.com`, `api.github.com`, `objects.githubusercontent.com`, `pypi.org`, `files.pythonhosted.org`, `crates.io`, `proxy.golang.org`) + durable `parkAtGate` confirm for unknown hosts. | Zero surprise breakage for SSH `git` or local dev servers; real kernel-enforced protection immediately available to opt into and dogfood before promoting to default. | Not on by default until dogfooded. |
| **Option B** | **Always on in `Strict` mode only**; `Scoped` and `YOLO` keep current FS-only Seatbelt. | Tight coupling to existing mode mental model; zero extra toggle. | Leaves default `Scoped` mode unprotected against network exfiltration. |
| **Option C** | **Always on in `Strict` and `Scoped`**, bypassed in `YOLO`. | Strong default posture for `Scoped`. | Immediate breaking change for `Scoped` users running SSH `git` or local DB/API tests without an escape hatch. |

---

## Final Decision (Option A — Accepted)

Owner approved **Option A** with the following hardened implementation invariants (verified empirically on macOS 15 + Node 24):

1. **Opt-in toggle, enforced across all permission modes (including `YOLO`):** controlled by `policy.sandbox_network_egress` (default `false`) in **Settings → General → Permissions**. When enabled, outbound host allowlisting and hard SSRF/metadata denies stay active in `Strict`, `Scoped`, and `YOLO` (matching filesystem Seatbelt).
2. **Fail-closed `403` + Output log (no socket-held `uiGate.ask`):** unknown or denied hosts return `403 Forbidden` with `X-OpenPi-Blocked-Host: <host>`, plain-text reason body, and an Output log line (`[network-sandbox] Blocked outbound request to <host>:<port> (<reason>)`). Holding HTTP/CONNECT sockets open on interactive prompts causes client timeouts and shutdown hangs, so `network_host` rules are restricted to `Allow` / `Deny` on the `local` scope (explicit `Deny` overrides the curated default allowlist).
3. **Loopback proxy authentication & port confinement:** binds `127.0.0.1:0` with a per-process 24-byte random hex token authenticated via Basic `Proxy-Authorization` (`407 Proxy Authentication Required` challenge for `curl`/`git`/Python clients). Strips hop-by-hop headers (`Proxy-Authorization`, `Proxy-Connection`, `Connection`-listed headers). Permits only ports `80` and `443` on both plain HTTP and `CONNECT` (required for Node 24 `NODE_USE_ENV_PROXY=1`, which uses `CONNECT host:80` for plain HTTP).
4. **Full IANA IPv4/IPv6 SSRF guard & DNS pinning:** resolves DNS in Electron main via `dns.promises.lookup(..., { all: true })`, rejects any non-public IANA IPv4/IPv6 CIDR (including loopback, IMDS `169.254/16`, RFC1918, CGNAT `100.64/10`, multicast, link-local, unique-local, NAT64, IPv4-mapped `::ffff:*`, IPv4-compatible `::/96`, and `%zoneId`), and pins the verified address list into `net.connect` / `http.request` with `autoSelectFamily: true` (Happy Eyeballs, zero DNS rebinding). Corporate `HTTP_PROXY`/`HTTPS_PROXY` env vars chain cleanly over HTTP while enforcing target host allowlist, port `80`/`443`, and IP-literal blocks first and failing closed on unsupported `socks5://`; DNS resolution on chained requests is intentionally delegated to the corporate proxy because split-DNS corporate networks cannot resolve external hostnames locally and corporate proxies require hostnames (not raw IPs) for SNI/ACLs.
5. **macOS Seatbelt profile (`electron/services/macosSandboxNetwork.ts`):** emits `(deny network-outbound)`, `(deny network-inbound)`, `(deny network-bind)`, `(allow network-outbound (remote tcp4 "localhost:<proxyPort>"))` (denying `[::1]`, UDP, other loopback ports, direct DNS, and `/var/run/mDNSResponder`), plus `sandboxTmpDir`-scoped `unix-socket` rules so `node` IPC/workers, `git`, and `python3` continue working. Injects `HTTP_PROXY`/`HTTPS_PROXY`/`http_proxy`/`https_proxy`/`NODE_USE_ENV_PROXY=1` and clears `NO_PROXY`/`ALL_PROXY`/`npm_config_*proxy` after caller env.
6. **Curated dev-registry allowlist (`src/lib/egressAllowlist.ts`, 14 hosts):** `registry.npmjs.org`, `github.com`, `api.github.com`, `objects.githubusercontent.com`, `raw.githubusercontent.com`, `codeload.github.com`, `pypi.org`, `files.pythonhosted.org`, `crates.io`, `index.crates.io`, `static.crates.io`, `proxy.golang.org`, `sum.golang.org`, `storage.googleapis.com`. Displayed read-only in **Settings → General → Permissions → Network egress**, where users can add custom `Allow` hosts/subdomains (`*.example.com`) or explicitly `Deny` any built-in host.
