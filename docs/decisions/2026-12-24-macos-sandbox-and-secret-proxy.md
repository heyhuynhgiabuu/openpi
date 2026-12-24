# macOS Seatbelt Read-Side Tightening and TLS-MITM Secret Proxy RFC

- **Date:** 2026-12-24
- **Status:** Part A Accepted (`v0.13.x`, opt-in default `false`); Part B Proposed RFC (**no MITM code shipped**)
- **Related:** `docs/decisions/2026-12-18-egress-proxy-network-sandbox.md`, `server/services/macosSandbox.ts`, `server/services/egressProxy.ts`

## Part A: Opt-in Strict Home Reads (`policy.sandbox_strict_home_reads`)

### Problem
On macOS, Seatbelt runs with `(allow default)` and denies only known secret paths (`.ssh`, `.aws`, `.kube`, `.gnupg`, `.env*`, shell histories, `~/.pi/agent/auth*`, `/etc/shadow`, and Coca `hardRoots`). Personal folders (`~/Documents`, `~/Desktop`, `~/Downloads`), Apple PIM/Keychain stores (`~/Library/{Keychains,Mail,Messages,Safari}`), browser profiles (Chrome, Firefox, Arc, Brave, Edge), and sensitive `~/.config` subdirectories (`gh`, `gcloud`, `op`, `1Password`, `hub`, `rclone`, `stripe`, `vercel`, `wrangler`, `netlify`, `supabase`, `heroku`, `doctl`) remain readable to sandboxed agent shell commands.

### Decision
Add opt-in preference `policy.sandbox_strict_home_reads` (default `false`):
1. Deny `file-read*` on `STRICT_HOME_READ_DENY_SUBPATHS` (both lexical and canonicalized home paths).
2. Immediately re-allow `file-read*` for `canonicalWs`, resolved `gitDirs`, `canonicalTmp`, and `extraWritableDirs` so a workspace located inside `~/Documents/my-repo` remains readable/writable while sibling `~/Documents/secret.txt` is kernel-denied.
   - Allow `file-read-metadata` strictly on literal ancestor directories inside denied personal folders (including lexical symlink parents when a personal folder is symlinked) so `realpathSync(process.cwd())` succeeds without exposing sibling entries.
   - For git worktree/submodule subdirectories inside a denied personal folder, allow literal `file-read*` on the enclosing `.git` pointer file (writes remain denied by the `.git` write-deny regex).
   - For monorepo subdirectories strictly nested inside a denied personal folder, allow literal `file-read-data` on `<repoRoot>` so macOS `getcwd()` succeeds after `git` chdirs to the repo root (tradeoff: direct filenames in `<repoRoot>` are listable, though file contents and sibling subdirectories stay denied). Never grant `file-read-data` when `<repoRoot>` equals a top-level denied personal folder itself (e.g., `git init ~/Documents`).
3. Preserve developer toolchain paths by **not** denying `~/.nvm`, `~/.cargo`, `~/.rustup`, `~/.pyenv`, `~/.local`, `~/.config/git`, `~/Library/Caches`, or `~/Library/Preferences` (build tools, package managers, and runtimes rely on user caches and preferences). `~/Library/Mobile Documents` (iCloud Drive), `~/Library/Cookies`, `~/Library/Group Containers`, `~/Movies`, `~/Pictures`, and `~/Music` are included in `STRICT_HOME_READ_DENY_SUBPATHS`.
4. `.git` pointer targets (`gitdir:` / `commondir`) are only re-allowed when `isGenuineGitDir` confirms a non-symlink directory containing a regular `HEAD` file and either an `objects` directory or regular `commondir` file, and never when equal to a top-level denied personal folder.
5. Emit `.env`, SSH private keys, `HOME_SECRET_SUBPATHS`, `HOME_SECRET_LITERALS`, `/etc/shadow`/`sudoers`, and Coca `hardRoots` **after** the re-allow so last-match SBPL rules keep secrets denied even inside `~/Documents/my-repo`. When `strictHomeReads` is enabled, scope safe `.env.{example,sample,template,dist}` read re-allows strictly to `readReallows` (workspace, git dirs, temp, extra writable dirs).

## Part B: TLS-MITM Placeholder Secret Proxy (RFC Only — Not Implemented)

Inspired by Gondolin's placeholder secret injection, a future daemon-hosted proxy would let sandboxed tools call approved HTTPS APIs without ever seeing raw API keys in process env or filesystem.

### Threat Model
- **Assets:** Upstream API tokens (GitHub, OpenAI, Anthropic, npm, cloud APIs) stored in Coca's AES-256-GCM encrypted store; local CA private key.
- **Adversary:** Prompt-injected or compromised agent shell command running inside Seatbelt/`bwrap`, attempting to (1) exfiltrate real credentials via stdout, files, or unauthorized hosts, (2) trick the proxy into injecting secret A into host B, (3) forge/steal the local CA private key, or (4) downgrade to HTTP / bypass SNI vs `Host` validation.

### Proposed Architecture
1. **Per-daemon ephemeral/encrypted local CA:**
   - Root CA generated with ECDSA P-256, stored encrypted under `COCA_KEY_FILE` (or ephemeral per daemon boot).
   - Private key **never** written into workspace or sandbox-readable dirs; strictly owned by daemon process inside `hardRoots` (`0700`/`0600`, `O_NOFOLLOW`).
   - Leaf certs minted in RAM per approved hostname (short TTL, max 24h), never cached on disk.
2. **Placeholder token contract:**
   - Child env receives opaque per-session placeholder strings (`coca_ph_<base64url(128-bit-rand)>`) bound in daemon RAM to `{ secretId, allowedHosts: string[], allowedHeader/QueryLocations, expiresAt, conversationId }`.
   - Real secret values never enter child env, command args, `pi_entries`, or logs.
3. **Host binding & header/body substitution rules:**
   - Substitution runs **only** after TLS termination against an explicit `(placeholder, targetHostname, port=443)` triple:
     - Verify SNI hostname matches HTTP `Host` header (exact lowercase match after punycode/IDNA normalization; reject mismatches with `403`).
     - Verify DNS resolution of target hostname rejects loopback/RFC1918/link-local/metadata IPs (existing `egressProxy` SSRF guard).
     - Restrict injection to configured HTTP headers (`Authorization`, `x-api-key`, `Private-Token`, etc.) by default; never perform blind request-body string replacement unless explicitly opted in per secret rule.
     - Strip placeholder values from requests going to non-matching hosts and return `403` with audit log (never echoing secret or placeholder).
     - Strip injected `Authorization` / secret headers on HTTP redirects (`301`/`302`/`303`/`307`/`308`) to any non-allowed or cross-origin host before following.
4. **Trust store wiring (macOS & Linux):**
   - Pass generated CA cert via env (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO`, `CARGO_HTTP_CAINFO`) rather than mutating the host OS System/User Keychain.
   - Note tools that ignore env CA bundles (e.g. statically linked Go binaries using macOS Security.framework or pinned clients) will fail closed with TLS errors unless documented per toolchain.
5. **Failure modes & kill switch:**
   - Independent kill switch preference `policy.sandbox_secret_proxy` (default `false`, separate from `sandboxNetworkEgress`) disables placeholder issuance and MITM termination immediately.
   - Proxy unavailable -> fail closed when `policy.sandbox_secret_proxy` or `sandboxNetworkEgress` is enabled (never fall back to direct network with placeholders).
   - Placeholder leaked to stdout/stderr -> useless outside this daemon session and immediately revocable by rotating placeholders per conversation or daemon restart.
   - Response scrubbing: redact accidental echoed real secret values (exact match + base64/URL-encoded forms) from upstream HTTP responses before forwarding to the child.
6. **Prerequisites before implementation:**
   - Human approval of this RFC and key-rotation UX.
   - Streaming HTTP/1.1 + HTTP/2 proxy hardening with body size caps and timeout tests.
   - Dedicated red-team tests covering SNI/Host mismatch, redirect stripping (`302` to attacker host must NOT carry injected `Authorization`), SSRF DNS rebinding, and CA key confinement.
