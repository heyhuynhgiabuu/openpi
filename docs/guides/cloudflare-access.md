# Running Coca Behind Cloudflare Tunnel + Cloudflare Access

Use Cloudflare Tunnel (`cloudflared`) and Cloudflare Access when corporate policy blocks VPNs (such as Tailscale) and you need private HTTPS + HTTP/2 access to your 24/7 host from multiple devices.

## 1. Create the Cloudflare Tunnel

Route your custom hostname (for example `coca.example.com`) to the loopback-only daemon:

```text
https://coca.example.com  ->  http://127.0.0.1:8787
```

*(Substitute your configured port if different, e.g. `8788`.)*

Keep the daemon bound to `127.0.0.1`. Do not bind publicly or expose the port on your router.

> **Troubleshooting QUIC/UDP stalls:** If `cloudflared` logs `timeout: no recent network activity` or browsers hang loading large JS bundles after Access login, pass `--protocol http2` (after `tunnel`) in your `cloudflared` LaunchDaemon/service arguments (or set `TUNNEL_TRANSPORT_PROTOCOL=http2`) so tunnel traffic uses TCP `7844` instead of UDP QUIC.

## 2. Protect the hostname with Cloudflare Access

1. In Cloudflare Zero Trust, create a **Self-hosted Application** covering `coca.example.com`.
2. Add an Allow policy restricted to your own identity (email OTP, passkey, or GitHub/Google SSO) — remember to click **Save** on the application after attaching the policy.
3. Record:
   - Your **Team Domain** (`myteam` or `myteam.cloudflareaccess.com`)
   - The application **Audience (`AUD`) Tag**

## 3. Configure `daemon.json` (`0600`)

`cfAccessTeam` and `cfAccessAud` must be set together in `<data-dir>/daemon.json` (mode `0600`). Do not set them one at a time via `coca config set`, because schema validation enforces the pair atomically:

```json
{
  "host": "127.0.0.1",
  "port": 8787,
  "trustProxy": true,
  "allowedOrigins": ["https://coca.example.com"],
  "controlEnabled": true,
  "cfAccessTeam": "myteam.cloudflareaccess.com",
  "cfAccessAud": "<your-application-audience-tag>",
  "keyFile": "/Users/you/.coca/master.key"
}
```

Ensure strict owner-only permissions:

```bash
chmod 600 ~/.coca/daemon.json
```

> **Fail-closed behavior:** Once `cfAccessTeam` and `cfAccessAud` are configured, **every** HTTP request and WebSocket upgrade to the daemon (including direct `http://127.0.0.1:8787`) requires a valid `Cf-Access-Jwt-Assertion` RS256 JWT; missing/invalid tokens return `403 { "error": "cf_access_invalid" }`, and unreachable JWKS returns `503 { "error": "cf_access_unavailable" }`. Local CLI commands (`coca status`, `coca stop`, `coca pair`, `coca devices`, `coca doctor`) continue working via the separate Unix control socket.

## 4. Install, verify, and pair

```bash
coca service install --data-dir ~/.coca
coca doctor
coca pair --qr --url https://coca.example.com
```

`coca doctor`, `coca status`, `coca stop`, and `coca pair` automatically detect the installed service `--data-dir` when `--data-dir` / `COCA_DATA_DIR` / `OPENPI_DATA_DIR` are omitted.

## 5. Session expiry behavior

When the Cloudflare Access `CF_Authorization` cookie expires in the browser, Coca returns `403 cf_access_invalid` (or Cloudflare redirects with `302`). Coca displays a clickable **Reload to sign in** banner without wiping your paired `deviceToken` from `localStorage`.
