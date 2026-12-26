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

> **Fail-closed behavior:** Once `cfAccessTeam` and `cfAccessAud` are configured, **every** HTTP request and WebSocket upgrade to the tunneled listener (including direct `http://127.0.0.1:8787`) requires a valid `Cf-Access-Jwt-Assertion` RS256 JWT; missing/invalid tokens return `403 { "error": "cf_access_invalid" }`, and unreachable JWKS returns `503 { "error": "cf_access_unavailable" }`. Local CLI commands (`coca status`, `coca stop`, `coca pair`, `coca devices`, `coca doctor`) continue working via the separate Unix control socket.
>
> **Direct Mac browser access without CF Access:** Never bypass CF Access on the tunneled port. Instead, configure a second non-tunneled loopback listener (e.g. `coca config set localPort 8789`), which binds strictly to `127.0.0.1` with `trustProxy: false`, empty `allowedOrigins`, and no CF Access check while still enforcing `Host`, `Origin`, `Sec-Fetch-Site`, and device bearer auth. Note that `http://127.0.0.1:8789` is a separate origin from `https://coca.example.com` (separate paired token and file cookie). For POSIX CLI/helper IPC, `localSocketPath` binds an owner-only `0600` Unix socket inside an existing `0700` directory.

## 4. Install, verify, and pair

```bash
coca service install --data-dir ~/.coca
coca doctor
coca pair --qr --url https://coca.example.com
```

`coca doctor`, `coca status`, `coca stop`, and `coca pair` automatically detect the installed service `--data-dir` when `--data-dir` / `COCA_DATA_DIR` / `OPENPI_DATA_DIR` are omitted.

## 5. Session expiry behavior

When the Cloudflare Access `CF_Authorization` cookie expires in the browser, Coca returns `403 cf_access_invalid` (or Cloudflare redirects with `302`). Coca displays a clickable **Reload to sign in** banner without wiping your paired `deviceToken` from `localStorage`.

## 6. Separate-Origin Live Dev Preview

Never proxy local dev servers under your Coca origin (`https://coca.example.com/api/...`). Instead, enable Coca's dedicated loopback preview proxy on a separate port (`previewPort`) and route per-app single-level hostnames (`p-<slug>.example.com`) to it:

1. **Cloudflare Tunnel ingress order** (first-match-wins — note `cloudflared` rejects prefix globs like `p-*.example.com`, so place explicit apps **above** the wildcard `*.example.com` rule, or add explicit per-slug hostnames):

```yaml
ingress:
  - hostname: coca.example.com
    service: http://127.0.0.1:8788
  - hostname: "*.example.com"
    service: http://127.0.0.1:8790
  - service: http_status:404
```

   Single-level hostnames (`p-<slug>.example.com`) are covered by Cloudflare's free Universal SSL wildcard (`*.example.com`), whereas two-level hostnames (`*.preview.example.com`) require Advanced Certificate Manager (ACM). Coca's preview proxy fail-closes with `404` for any host that does not match a registered `p-<slug>.<previewBaseDomain>`.

2. **Dedicated Cloudflare Access application:** Create a separate Self-hosted Application for your preview hostnames with a **distinct `AUD` tag** (`previewCfAccessAud`, never reusing `cfAccessAud`) and keep its cookie host-only (never `Domain=.example.com`).

3. **Configure `daemon.json` (`0600`):**

```json
{
  "previewPort": 8790,
  "previewBaseDomain": "example.com",
  "previewCfAccessAud": "<dedicated-preview-application-aud-tag>"
}
```

4. **Security boundary note:** Coca strips `Cookie`, `Authorization`, and `Cf-Access-*` upstream, strips `Domain=` attributes from downstream `Set-Cookie` headers, drops `Strict-Transport-Security`/`Alt-Svc`, blocks all active Coca daemon ports + privileged ports `< 1024`, and opens previews top-level (`target="_blank" rel="noopener noreferrer"`). Because `p-<slug>.example.com` and `coca.example.com` still share the registrable site `example.com`, HTTP header stripping cannot prevent malicious client-side JavaScript on a preview page from setting a same-site `document.cookie` with `Domain=.example.com`; for full cross-site isolation of untrusted dev apps, serve previews on a separate registrable domain.
