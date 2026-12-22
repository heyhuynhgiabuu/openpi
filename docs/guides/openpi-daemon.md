# Running `openpi-daemon` Headless (Mac mini & Linux VPS)

`openpi-daemon` (`out/daemon/index.js`) runs OpenPi's durable agent runtime, SQLite database (`openpi.sqlite`), encrypted credential store, and multi-session PWA HTTP/SSE server as a pure Node.js process with **zero Electron runtime dependency**.

## Prerequisites

- **Node.js `>= 22.19.0`**
- Build artifacts on the host (or synced from CI/build machine):

```bash
npm ci
npm run build
```

This builds `out/daemon/index.js`, the full desktop-parity renderer UI at `out/renderer/` (served by default), and the lightweight mobile PWA shell at `out/pwa/` (served with `--ui pwa`).

## 1. Initialize the master key

`openpi-daemon` encrypts stored provider credentials with a 32-byte AES-256-GCM master key loaded from `OPENPI_KEY_FILE` (refuses any file with group/world permissions: `mode & 0o077 !== 0`).

```bash
node out/daemon/index.js key init --data-dir /var/lib/openpi
export OPENPI_KEY_FILE=/var/lib/openpi/master.key
```

Pass `--key-file <path>` to place the key elsewhere. `key init` writes the file with mode `0600` and refuses to overwrite an existing file or symlink. On Linux with `systemd`, you can alternatively supply the key via `LoadCredential=openpi-master-key:/path/to/master.key` (OpenPi scrubs `OPENPI_*` and `CREDENTIALS_DIRECTORY` from interactive PTY spawns).

## 2. Configure provider credentials

All credential subcommands acquire `daemon.lock`, so stop a running daemon before mutating credentials via the CLI.

```bash
# Preferred: reads API key from stdin only (never pass secrets in argv)
printf '%s\n' "$ANTHROPIC_API_KEY" | node out/daemon/index.js auth set-key anthropic --data-dir /var/lib/openpi

# Optional: one-way import from ~/.pi/agent/auth.json
node out/daemon/index.js auth import --data-dir /var/lib/openpi
# Add --overwrite to replace existing stored entries

# Inspect configured providers (never prints secret values)
node out/daemon/index.js auth list --data-dir /var/lib/openpi
```

> **Rotating OAuth warning:** Importing OAuth refresh tokens from `~/.pi/agent/auth.json` into OpenPi will invalidate CLI Pi sessions on the first token refresh. Prefer dedicated API keys for 24/7 headless daemons.

## 3. Register allowed workspaces

`POST /api/conversations` only creates sessions inside explicitly registered local workspace directories. Register them ahead of time or pass repeatable `--workspace` flags at startup:

```bash
node out/daemon/index.js workspace add /path/to/repo --data-dir /var/lib/openpi
```

## 4. Start the daemon & pair devices

By default `openpi-daemon` binds to `127.0.0.1:8787` and serves the full OpenPi renderer UI from `out/renderer/` (`--ui renderer`). Pass `--ui pwa` to serve the lightweight mobile PWA shell from `out/pwa/` instead:

```bash
OPENPI_KEY_FILE=/var/lib/openpi/master.key \
  node out/daemon/index.js \
  --data-dir /var/lib/openpi \
  --host 127.0.0.1 \
  --port 8787 \
  --workspace /path/to/repo \
  --control-enabled \
  --print-pair-code
```

### Runtime pairing (`SIGUSR2`)

To mint a fresh 6-digit pairing code (valid 5 minutes, single-use) while the daemon is already running:

```bash
kill -USR2 <daemon-pid>
```

The daemon prints a JSON line to stdout:

```json
{"event":"pairing_code","code":"123456","expiresAt":1797000000000}
```

- OpenPi uses **`SIGUSR2`** (never `SIGUSR1`, which Node.js reserves for the V8 debugger inspector).
- Restrict daemon stdout/stderr logs (`launchd` log files or `journald`) to the owning user only so pairing codes are never readable by other local accounts.

### CLI flags reference

| Flag | Purpose |
| --- | --- |
| `--data-dir <path>` | Override `OPENPI_DATA_DIR` |
| `--host <addr>` | Bind host (default: `127.0.0.1`) |
| `--port <port>` | Bind port (default: `8787`; `0` for ephemeral) |
| `--socket <path>` | Bind to POSIX Unix domain socket (`0600`) |
| `--local-attach-token` | Write/reuse a `0600` `local-attach.token` file for local Electron attach (requires `--socket`; unlinked on device revocation) |
| `--ui <renderer\|pwa>` | Static web UI mode: `renderer` (default full UI from `../renderer`) or `pwa` (lightweight mobile shell from `../pwa`) |
| `--web-dir <path>` | Override full renderer UI directory (default: `../renderer`) |
| `--shell-dir <path>` | Override static PWA shell directory (default: `../pwa`; switches default `--ui` to `pwa` when `--web-dir` is omitted) |
| `--no-shell` | Disable serving any static web UI |
| `--workspace <path>` | Register allowed local workspace directory (repeatable) |
| `--allow-lan` | Opt in to non-loopback TCP bind (use behind Tailscale/HTTPS proxy) |
| `--trust-proxy` | Trust first `X-Forwarded-Proto` token for `Origin` CSRF checks (also skips strict `Host` header pinning; use only on loopback behind a trusted proxy) |
| `--allowed-origin <origin>` | Allow explicit `Origin` for CSRF checks (repeatable) |
| `--control-enabled` | Enable prompt, steer, follow-up, abort, session create, and model switch endpoints |
| `--print-pair-code` | Generate and print an initial 6-digit pairing code on startup |

## 5. Expose securely over HTTPS + HTTP/2

- **Cloudflare Tunnel + Cloudflare Access (no VPN required):** see [cloudflare-access.md](cloudflare-access.md) for `cfAccessTeam` / `cfAccessAud` JWT hardening, `daemon.json`, `openpi service install`, and `openpi doctor`.
- **Tailscale Serve:** keep `--host 127.0.0.1` and terminate TLS with Tailscale Serve:

```bash
tailscale serve --bg 8787
```

Then start the daemon with:

```bash
--host 127.0.0.1 \
--port 8787 \
--trust-proxy \
--allowed-origin https://<machine>.<tailnet>.ts.net \
--control-enabled
```

## 6. Service templates

### macOS `launchd` (`~/Library/LaunchAgents/com.openpi.daemon.plist`)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.openpi.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>/Users/you/openpi/out/daemon/index.js</string>
    <string>--data-dir</string>
    <string>/Users/you/.openpi-daemon</string>
    <string>--host</string>
    <string>127.0.0.1</string>
    <string>--port</string>
    <string>8787</string>
    <string>--workspace</string>
    <string>/Users/you/dev/my-repo</string>
    <string>--trust-proxy</string>
    <string>--allowed-origin</string>
    <string>https://mac-mini.your-tailnet.ts.net</string>
    <string>--control-enabled</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>OPENPI_KEY_FILE</key>
    <string>/Users/you/.openpi-daemon/master.key</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/Users/you/.openpi-daemon/daemon.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/you/.openpi-daemon/daemon.err.log</string>
  <key>Umask</key>
  <integer>63</integer>
</dict>
</plist>
```

Load and pair:

```bash
launchctl load -w ~/Library/LaunchAgents/com.openpi.daemon.plist
chmod 600 ~/.openpi-daemon/daemon.log ~/.openpi-daemon/daemon.err.log
# Mint a pairing code at runtime:
kill -USR2 "$(pgrep -f 'out/daemon/index.js')" && tail -n 5 ~/.openpi-daemon/daemon.log
```

### Linux `systemd` (`/etc/systemd/system/openpi-daemon.service`)

Ensure `/opt/openpi/out` and `/opt/openpi/node_modules` are readable by `openpi`, and `/srv/repos/my-repo` already exists and is owned/writable by `openpi`. Create the dedicated service user and group, private data directory (`0700`), and initialize `master.key` / credentials / workspaces **as that user** from `/opt/openpi` (keeping `master.key` mode `0600` owned by `openpi:openpi`):

```bash
cd /opt/openpi
sudo useradd --system --user-group --home-dir /var/lib/openpi --shell /usr/sbin/nologin openpi
sudo install -d -o openpi -g openpi -m 700 /var/lib/openpi
sudo -u openpi node /opt/openpi/out/daemon/index.js key init --data-dir /var/lib/openpi
printf '%s\n' "$ANTHROPIC_API_KEY" | sudo -u openpi env OPENPI_KEY_FILE=/var/lib/openpi/master.key \
  node /opt/openpi/out/daemon/index.js auth set-key anthropic --data-dir /var/lib/openpi
sudo -u openpi node /opt/openpi/out/daemon/index.js workspace add /srv/repos/my-repo --data-dir /var/lib/openpi
```

Then install the unit file:

```ini
[Unit]
Description=OpenPi Headless Daemon
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=openpi
Group=openpi
UMask=0077
WorkingDirectory=/opt/openpi
Environment=OPENPI_KEY_FILE=/var/lib/openpi/master.key
ExecStart=/usr/bin/node /opt/openpi/out/daemon/index.js \
  --data-dir /var/lib/openpi \
  --host 127.0.0.1 \
  --port 8787 \
  --workspace /srv/repos/my-repo \
  --trust-proxy \
  --allowed-origin https://vps.your-tailnet.ts.net \
  --control-enabled
KillSignal=SIGTERM
TimeoutStopSec=15
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Enable and pair:

```bash
sudo systemctl enable --now openpi-daemon
sudo systemctl kill -s USR2 openpi-daemon
sudo journalctl -u openpi-daemon -n 5 --no-pager
```

## 7. Full Web UI transports & Electron thin-shell attach mode

When serving `--ui renderer` (default), `openpi-daemon` keeps CSP strict at `connect-src 'self';` and uses:

- **Interactive PTY Terminal:** same-origin `WS /api/pty/ws?ticket=...` using single-use short-TTL tickets minted via `POST` (never long-lived tokens in URLs).
- **Image uploads:** `POST /api/uploads/ticket` + `PUT /api/uploads/:ticket` (8 MB max, auth-before-body, aborted immediately on device revocation) referenced via `uploadIds`.
- **Workspace file preview/media:** cookie-authenticated `/api/files/` (`HttpOnly; SameSite=Strict; Path=/api/files/`, `Range` `206` support).

### One-time credential migration (`safeStorage` → `OPENPI_KEY_FILE`)

Stop any running OpenPi Desktop or `openpi-daemon` instance sharing Electron's `userData` directory (`~/Library/Application Support/OpenPi` on macOS, `~/.config/OpenPi` on Linux), initialize a `0600` keyfile first, then migrate all three encrypted SQLite tables (`provider_credentials`, `mcp_oauth_state`, `web_search_credentials`) in Electron's `userData/openpi.sqlite` **in place** (pass `--user-data-dir <dir>` if migrating a different data directory such as `~/.openpi-daemon`):

```bash
# Example sharing Electron's userData directory (or pass --user-data-dir ~/.openpi-daemon below)
node out/daemon/index.js key init --data-dir "$HOME/Library/Application Support/OpenPi"
npx electron . --migrate-credentials-to-key-file "$HOME/Library/Application Support/OpenPi/master.key"
# Alternative env var:
OPENPI_MIGRATE_KEY_FILE="$HOME/Library/Application Support/OpenPi/master.key" npx electron .
```

The migration runner fails closed if `safeStorage` is unavailable, `openpi.sqlite` is missing or fails `PRAGMA quick_check(1)`, the keyfile is not `0600`, or `daemon.lock` is held.

### Attaching Electron as a thin shell

Embedded mode remains the default (`openpi` / `npx electron .`). To attach Electron to an already running daemon without opening `openpi.sqlite` or acquiring `daemon.lock` (quitting Electron never stops the external daemon):

```bash
# Local Unix socket (recommended on macOS/Linux; auto-reads 0600 local-attach.token)
node out/daemon/index.js --data-dir ~/.openpi-daemon --socket ~/.openpi-daemon/openpi.sock --local-attach-token --control-enabled
npx electron . --attach unix://$HOME/.openpi-daemon/openpi.sock
# Optional: --attach-token-file /path/to/local-attach.token (or OPENPI_DAEMON_SOCKET / OPENPI_DAEMON_TOKEN_FILE)

# Loopback HTTP or remote HTTPS (tokens stored encrypted via safeStorage in attach-tokens.json)
npx electron . --attach http://127.0.0.1:8787
npx electron . --attach https://mac-mini.your-tailnet.ts.net
# Alternative env var: OPENPI_DAEMON_URL
```

Plaintext non-loopback `http://` attach URLs, embedded URL credentials, and URL path/query/fragment suffixes are rejected at startup.

## Operational Notes & Constraints

- **Single-writer SQLite (`daemon.lock`):** Never launch OpenPi Desktop against the same `--data-dir` while `openpi-daemon` is running (and vice versa). CLI subcommands (`auth`, `workspace add`) also acquire `daemon.lock`.
- **Headless browser tool:** `GET /api/capabilities` reports `browserAvailable: false`, and the PWA displays `Headless · browser tool unavailable`. `openpi.browser` requires the Electron `WebContentsView` shell.
- **Plain HTTP/1.1 multi-tab SSE limit:** Each open PWA tab holds **two** SSE streams (`/api/events` for gates/capabilities + `/api/conversations/:id/events` for the active transcript). Over plain HTTP/1.1, browsers cap concurrent connections per origin at 6, so opening 3+ tabs simultaneously can stall requests. Serving behind **Tailscale Serve or an HTTPS reverse proxy with HTTP/2** eliminates this limit.
- **Session-creation rate limit:** `POST /api/conversations` enforces a per-server sliding window of **10 creates/min per device** and **30 creates/min global** (returns `429 rate_limited`) to prevent a stolen token from flooding SQLite/disk.
- **No HTTP pairing or secret writes:** Pairing code generation (`--print-pair-code` / `SIGUSR2`) and credential writes (`auth set-key`, `auth import`) are strictly host-local.
