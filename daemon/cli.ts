import { startOpenPiDaemon } from './runtime'
import pkg from '../package.json' with { type: 'json' }

interface ParsedCliArgs {
  help: boolean
  dataDir?: string
  host?: string
  port?: number
  socketPath?: string
  allowNonLoopback: boolean
  trustProxy: boolean
  allowedOrigins: string[]
  printPairCode: boolean
  controlEnabled: boolean
}

const USAGE = `Usage: openpi-daemon [options]

Options:
  --data-dir <path>         Override OPENPI_DATA_DIR
  --host <addr>             Bind host (default: 127.0.0.1)
  --port <port>             Bind port (default: 8787; 0 for ephemeral)
  --socket <path>           Bind to Unix domain socket (chmod 0600 on POSIX)
  --allow-lan               Allow non-loopback TCP bind (use behind Tailscale/HTTPS proxy)
  --trust-proxy             Trust first X-Forwarded-Proto token for Origin checks
  --allowed-origin <origin> Allow explicit Origin for CSRF checks (repeatable)
  --control-enabled         Enable remote prompt/steer/follow-up/abort endpoints
  --print-pair-code         Generate and print an initial 6-digit pairing code
  --help                    Show this help message
`

function requireValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`)
  }
  return value
}

export function parseDaemonCliArgs(argv: readonly string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = {
    help: false,
    allowNonLoopback: false,
    trustProxy: false,
    allowedOrigins: [],
    printPairCode: false,
    controlEnabled: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    switch (arg) {
      case '--help':
      case '-h':
        parsed.help = true
        break
      case '--data-dir':
        parsed.dataDir = requireValue(argv, i, arg)
        i += 1
        break
      case '--host':
        parsed.host = requireValue(argv, i, arg)
        i += 1
        break
      case '--port': {
        const raw = requireValue(argv, i, arg)
        i += 1
        if (!/^(?:0|[1-9]\d{0,4})$/.test(raw)) {
          throw new Error(`Invalid --port value: "${raw}"`)
        }
        parsed.port = Number(raw)
        break
      }
      case '--socket':
        parsed.socketPath = requireValue(argv, i, arg)
        i += 1
        break
      case '--allow-lan':
        parsed.allowNonLoopback = true
        break
      case '--trust-proxy':
        parsed.trustProxy = true
        break
      case '--allowed-origin':
        parsed.allowedOrigins.push(requireValue(argv, i, arg))
        i += 1
        break
      case '--print-pair-code':
        parsed.printPairCode = true
        break
      case '--control-enabled':
        parsed.controlEnabled = true
        break
      default:
        throw new Error(`Unknown option: ${arg}`)
    }
  }
  return parsed
}

async function main(): Promise<void> {
  const args = parseDaemonCliArgs(process.argv.slice(2))
  if (args.help) {
    process.stdout.write(USAGE)
    return
  }

  const daemon = await startOpenPiDaemon({
    dataDir: args.dataDir,
    host: args.host,
    port: args.port,
    socketPath: args.socketPath,
    allowNonLoopback: args.allowNonLoopback,
    trustProxy: args.trustProxy,
    allowedOrigins: args.allowedOrigins,
    controlEnabled: args.controlEnabled,
    version: pkg.version,
  })

  const endpoint = daemon.socketPath
    ? `unix://${daemon.socketPath}`
    : `http://${daemon.bind.kind === 'tcp' ? daemon.bind.host : '127.0.0.1'}:${daemon.port}`
  console.log(
    JSON.stringify({
      event: 'listening',
      pid: process.pid,
      endpoint,
      port: daemon.port,
      dataDir: daemon.hostConfig.dataDir,
      cipherSource: daemon.cipherSource,
      version: daemon.hostConfig.version,
    })
  )

  if (args.printPairCode) {
    const pairing = daemon.auth.beginPairing()
    console.log(
      JSON.stringify({ event: 'pairing_code', code: pairing.code, expiresAt: pairing.expiresAt })
    )
  }

  let shuttingDown = false
  const shutdown = (signal: string): void => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(JSON.stringify({ event: 'shutting_down', signal }))
    void daemon
      .stop()
      .then(() => {
        process.exitCode = 0
      })
      .catch((error) => {
        console.error(error instanceof Error ? error.message : String(error))
        process.exitCode = 1
      })
  }
  process.once('SIGINT', () => shutdown('SIGINT'))
  process.once('SIGTERM', () => shutdown('SIGTERM'))
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
