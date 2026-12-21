export interface ParsedCliArgs {
  help: boolean
  dataDir?: string
  host?: string
  port?: number
  socketPath?: string
  localAttachToken: boolean
  ui: 'pwa' | 'renderer'
  shellDir?: string
  webDir?: string
  noShell: boolean
  workspaces: string[]
  allowNonLoopback: boolean
  trustProxy: boolean
  allowedOrigins: string[]
  printPairCode: boolean
  controlEnabled: boolean
}

export const DAEMON_USAGE = `Usage: openpi-daemon [options]
       openpi-daemon key init [--key-file <path>] [--data-dir <path>]
       openpi-daemon auth set-key <provider> [--data-dir <path>]   (reads key from stdin)
       openpi-daemon auth import [--overwrite] [--data-dir <path>]
       openpi-daemon auth list [--data-dir <path>]
       openpi-daemon workspace add <path> [--data-dir <path>]

Options:
  --data-dir <path>         Override OPENPI_DATA_DIR
  --host <addr>             Bind host (default: 127.0.0.1)
  --port <port>             Bind port (default: 8787; 0 for ephemeral)
  --socket <path>           Bind to Unix domain socket (chmod 0600 on POSIX)
  --local-attach-token      Write/reuse 0600 local-attach.token for Electron attach (requires --socket)
  --ui <pwa|renderer>       Static UI mode: renderer (default) or pwa (lightweight mobile shell)
  --shell-dir <path>        Override static PWA shell directory (default: ../pwa)
  --web-dir <path>          Override full renderer UI directory (default: ../renderer)
  --no-shell                Disable serving any static web shell
  --workspace <path>        Register allowed local workspace directory (repeatable)
  --allow-lan               Allow non-loopback TCP bind (use behind Tailscale/HTTPS proxy)
  --trust-proxy             Trust first X-Forwarded-Proto token for Origin checks
  --allowed-origin <origin> Allow explicit Origin for CSRF checks (repeatable)
  --control-enabled         Enable remote prompt/steer/follow-up/abort/create/model endpoints
  --print-pair-code         Generate and print an initial 6-digit pairing code
  --help                    Show this help message

Signals (POSIX):
  SIGUSR2                   Mint and print a fresh 6-digit pairing code (never uses SIGUSR1)
`

function requireValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`)
  }
  return value
}

export interface ParsedCliArgsWithExplicit {
  readonly args: ParsedCliArgs
  readonly explicitFlags: ReadonlySet<string>
}

export function parseDaemonCliArgsWithExplicit(
  argv: readonly string[],
  options?: { readonly deferSocketCheck?: boolean }
): ParsedCliArgsWithExplicit {
  const parsed: ParsedCliArgs = {
    help: false,
    localAttachToken: false,
    ui: 'renderer',
    noShell: false,
    workspaces: [],
    allowNonLoopback: false,
    trustProxy: false,
    allowedOrigins: [],
    printPairCode: false,
    controlEnabled: false,
  }
  const explicitFlags = new Set<string>()
  let uiExplicit = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    switch (arg) {
      case '--help':
      case '-h':
        parsed.help = true
        break
      case '--data-dir':
        parsed.dataDir = requireValue(argv, i, arg)
        explicitFlags.add('dataDir')
        i += 1
        break
      case '--host':
        parsed.host = requireValue(argv, i, arg)
        explicitFlags.add('host')
        i += 1
        break
      case '--port': {
        const raw = requireValue(argv, i, arg)
        i += 1
        if (!/^(?:0|[1-9]\d{0,4})$/.test(raw)) {
          throw new Error(`Invalid --port value: "${raw}"`)
        }
        parsed.port = Number(raw)
        explicitFlags.add('port')
        break
      }
      case '--socket':
        parsed.socketPath = requireValue(argv, i, arg)
        explicitFlags.add('socketPath')
        i += 1
        break
      case '--local-attach-token':
        parsed.localAttachToken = true
        explicitFlags.add('localAttachToken')
        break
      case '--ui': {
        const raw = requireValue(argv, i, arg)
        i += 1
        if (raw !== 'pwa' && raw !== 'renderer') {
          throw new Error(`Invalid --ui value: "${raw}" (expected pwa or renderer)`)
        }
        parsed.ui = raw
        explicitFlags.add('ui')
        uiExplicit = true
        break
      }
      case '--shell-dir':
        parsed.shellDir = requireValue(argv, i, arg)
        explicitFlags.add('shellDir')
        i += 1
        break
      case '--web-dir':
        parsed.webDir = requireValue(argv, i, arg)
        explicitFlags.add('webDir')
        i += 1
        break
      case '--no-shell':
        parsed.noShell = true
        explicitFlags.add('noShell')
        break
      case '--workspace':
        parsed.workspaces.push(requireValue(argv, i, arg))
        i += 1
        break
      case '--allow-lan':
        parsed.allowNonLoopback = true
        explicitFlags.add('allowNonLoopback')
        break
      case '--trust-proxy':
        parsed.trustProxy = true
        explicitFlags.add('trustProxy')
        break
      case '--allowed-origin':
        parsed.allowedOrigins.push(requireValue(argv, i, arg))
        explicitFlags.add('allowedOrigins')
        i += 1
        break
      case '--print-pair-code':
        parsed.printPairCode = true
        break
      case '--control-enabled':
        parsed.controlEnabled = true
        explicitFlags.add('controlEnabled')
        break
      default:
        throw new Error(`Unknown option: ${arg}`)
    }
  }
  if (!options?.deferSocketCheck && parsed.localAttachToken && !parsed.socketPath) {
    throw new Error('--local-attach-token requires --socket')
  }
  if (!uiExplicit && parsed.shellDir !== undefined && parsed.webDir === undefined) {
    parsed.ui = 'pwa'
  }
  return { args: parsed, explicitFlags }
}

export function parseDaemonCliArgs(argv: readonly string[]): ParsedCliArgs {
  return parseDaemonCliArgsWithExplicit(argv).args
}
