# OS & Corporate Proxy Support

OpenPi routes main-process `http:` and `https:` `fetch()` traffic (LLM providers, OAuth flows, HTTP MCP servers, and Pi update checks) through an isolated, non-persistent Electron network session (`openpi-api-net`) with `credentials: 'omit'`.

## How Proxy Resolution Works

1. **OS System Proxy (default):** When no proxy environment variables are set, `openpi-api-net` uses Chromium `mode: 'system'`, which automatically honors macOS System Settings Proxies, Windows WinHTTP/Internet Options, Linux desktop proxy settings (including PAC, WPAD, and SOCKS5), and the OS root CA trust store (macOS Keychain, Windows Certificate Store, Linux NSS).
2. **Environment Variables:** Standard proxy variables override OS proxy mode:
   - `http_proxy` / `HTTP_PROXY`
   - `https_proxy` / `HTTPS_PROXY`
   - `all_proxy` / `ALL_PROXY`
   - `no_proxy` / `NO_PROXY`
   - Lowercase takes precedence over uppercase. `socks5h://` and `socks4a://` are normalized to `socks5://` and `socks4://`. `NO_PROXY=*` switches to `mode: 'direct'`.
   - On macOS and Linux, `enrichEnvFromLoginShell()` harvests allowlisted proxy variables and `NODE_EXTRA_CA_CERTS` from the user's login shell when launched from Finder/Dock without overwriting explicit launch environment values.
   - When environment proxies are active (`mode !== 'system'`), OpenPi also applies them to the `electron-updater` (`{ cache: false }`) and `persist:openpi-browser` partitions. `session.defaultSession` is left untouched.
3. **Loopback Bypass:** `<local>,localhost,127.0.0.1,[::1]` are always included in `proxyBypassRules` so loopback OAuth callbacks, local HTTP MCP servers, and local model endpoints never traverse a corporate proxy.
4. **Diagnostics:** Startup logs emit a redacted `[network] Proxy mode: ...` line, and Diagnostics bundles include a redacted `network` status object (`mode`, `proxyRules`, `proxyBypassRules`, `envSources`, `warnings`).

## Known Limitations

- **Amazon Bedrock (`@aws-sdk/client-bedrock-runtime`):** Uses the AWS SDK's Node HTTP handler rather than `globalThis.fetch`. It honors `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, and `NO_PROXY` for **HTTP and HTTPS proxy URLs only**; SOCKS proxies, PAC files, and OS system proxies without env vars are not supported by the Bedrock adapter.
- **Authenticated Environment Proxies (`http://user:pass@host:port`):** Electron `session.fetch` does not support embedded credentials in `proxyRules` or interactive 407 auth. OpenPi detects embedded credentials, never logs or exports them, emits a warning, and falls back to `mode: 'system'` (Bedrock still reads `process.env` directly and supports `user:pass@`).
- **Custom Corporate Root CAs:** Install corporate root CAs into the OS trust store (macOS Keychain, Windows Certificate Store, or Linux NSS) so Chromium `session.fetch` trusts them natively. `NODE_EXTRA_CA_CERTS` harvested from the login shell is passed to spawned child processes (`bash`, `stdio` MCP, terminal), but does not retroactively configure already-started Node TLS or Chromium TLS in the Electron main process.
- **OpenAI Codex WebSocket:** Attempts a direct `WebSocket` connection first (up to a 15-second connect timeout if outbound TCP:443 is dropped by a corporate firewall) before automatically falling back to proxied SSE over `globalThis.fetch`.
