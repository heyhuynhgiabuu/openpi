/**
 * Shared environment-variable sanitizers for child processes spawned by Electron main:
 * - `withoutElectronOwnVars`: strips Electron/Chromium-internal variables so user PTYs and child
 *   Node/Electron/Playwright tools are never corrupted by the host app's runtime flags.
 * - `scrubLocalBashEnv`: additionally strips `OPENPI_*` and secret-named variables for agent `bash`
 *   and stdio MCP servers while preserving toolchain/platform essentials (`PATH`, `HOME`, `TMPDIR`,
 *   `LANG`, `SSH_AUTH_SOCK`, CA/proxy vars, Windows `SystemRoot`/`APPDATA`/`USERPROFILE`, etc.).
 */

export const ELECTRON_OWN_ENV_VARS = [
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_RENDERER_URL',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'CHROME_DESKTOP',
  'NO_AT_BRIDGE',
  'FC_FONTATIONS',
] as const

const ELECTRON_OWN_SET: ReadonlySet<string> = new Set(ELECTRON_OWN_ENV_VARS)

const SENSITIVE_ENV_KEY_RE =
  /(?:^|_)(?:API_?KEY|SECRET|TOKEN|AUTH_?TOKEN|AUTH_?KEY|PASSWORD|PASSWD|PASSPHRASE|PRIVATE_KEY|ACCESS_KEY|CREDENTIALS?|CONNECTION_STRING|JWT|BEARER)(?:$|_)/i

const INTERNAL_OPENPI_ENV_RE = /^(?:COCA|OPENPI)_/i
const DAEMON_SECRET_PTY_ENV_RE = /^(?:(?:COCA|OPENPI)_.*|CREDENTIALS_DIRECTORY)$/i

/** Copy defined env vars without Electron/Chromium host-internal variables. */
export function withoutElectronOwnVars(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || ELECTRON_OWN_SET.has(key)) continue
    out[key] = value
  }
  return out
}

/**
 * Strip Electron host-internal variables, `COCA_*`, `OPENPI_*`, and `CREDENTIALS_DIRECTORY` for
 * interactive PTYs while preserving user tokens (`ptyShellIntegration.ts` sets `COCA_TERMINAL`
 * and `COCA_USER_ZDOTDIR` explicitly after scrubbing).
 */
export function scrubPtyEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || ELECTRON_OWN_SET.has(key)) continue
    if (DAEMON_SECRET_PTY_ENV_RE.test(key)) continue
    out[key] = value
  }
  return out
}

/** Strip Electron host-internal, `OPENPI_*`, and secret-named variables for agent/MCP children. */
export function scrubLocalBashEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const scrubbed: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || ELECTRON_OWN_SET.has(key)) continue
    if (INTERNAL_OPENPI_ENV_RE.test(key)) continue
    if (SENSITIVE_ENV_KEY_RE.test(key)) continue
    scrubbed[key] = value
  }
  return scrubbed
}
