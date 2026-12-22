# Running `openpi-daemon` Behind Cloudflare Tunnel + Cloudflare Access

Use Cloudflare Tunnel (`cloudflared`) and Cloudflare Access when corporate policy blocks VPNs (such as Tailscale) and you need private HTTPS + HTTP/2 access to your 24/7 host from multiple devices.

## 1. Create the Cloudflare Tunnel

Route your custom hostname (for example `openpi.example.com`) to the loopback-only daemon:

```text
https://openpi.example.com  ->  http://127.0.0.1:8787
```

Keep the daemon bound to `127.0.0.1`. Do not bind publicly or expose port `8787` on your router.

## 2. Protect the hostname with Cloudflare Access

1. In Cloudflare Zero Trust, create a **Self-hosted Application** covering `openpi.example.com`.
2. Add an Allow policy restricted to your own identity (email OTP, passkey, or SSO).
3. Record:
   - Your **Team Domain** (`myteam` or `myteam.cloudflareaccess.com`)
   - The application **Audience (`AUD`) Tag**

## 3. Configure `daemon.json` (`0600`)

`cfAccessTeam` and `cfAccessAud` must be set together in `<data-dir>/daemon.json` (mode `0600`). Do not set them one at a time via `openpi config set`, because schema validation enforces the pair atomically:

```json
{
  "host": "127.0.0.1",
  "port": 8787,
  "trustProxy": true,
  "allowedOrigins": ["https://openpi.example.com"],
  "controlEnabled": true,
  "cfAccessTeam": "myteam.cloudflareaccess.com",
  "cfAccessAud": "<your-application-audience-tag>",
  "keyFile": "/Users/you/.openpi-daemon/master.key"
}
```

Ensure strict owner-only permissions:

```bash
chmod 600 ~/.openpi-daemon/daemon.json
```

> **Fail-closed behavior:** Once `cfAccessTeam` and `cfAccessAud` are configured, **every** HTTP request and WebSocket upgrade to the daemon (including direct `http://127.0.0.1:8787`) requires a valid `Cf-Access-Jwt-Assertion` RS256 JWT; missing/invalid tokens return `403 { "error": "cf_access_invalid" }`, and unreachable JWKS returns `503 { "error": "cf_access_unavailable" }`. Local CLI commands (`openpi status`, `openpi stop`, `openpi pair`, `openpi devices`, `openpi doctor`) continue working via the separate Unix control socket.

## 4. Install, verify, and pair

```bash
openpi service install --data-dir ~/.openpi-daemon
openpi doctor
openpi pair --qr --url https://openpi.example.com
```

`openpi doctor`, `openpi status`, `openpi stop`, and `openpi pair` automatically detect the installed service `--data-dir` when `--data-dir` / `OPENPI_DATA_DIR` are omitted.

## 5. Session expiry behavior

When the Cloudflare Access `CF_Authorization` cookie expires in the browser, `openpi-daemon` returns `403 cf_access_invalid` (or Cloudflare redirects with `302`). OpenPi displays a clickable **Reload to sign in** banner without wiping your paired `deviceToken` from `localStorage`.
