import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DAEMON_USAGE, parseDaemonCliArgs } from './cliArgs'
import { runAuthCommand, runKeyInitCommand, runWorkspaceAddCommand } from './cliCommands'
import { startOpenPiDaemon } from './runtime'
import pkg from '../package.json' with { type: 'json' }

function defaultShellDirFromBundle(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../pwa')
}

function defaultWebDirFromBundle(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../renderer')
}

async function runSubcommand(argv: readonly string[]): Promise<boolean> {
  const [group, sub, ...rest] = argv
  if (group === 'key' && sub === 'init') {
    runKeyInitCommand(rest, { version: pkg.version })
    return true
  }
  if (group === 'auth') {
    await runAuthCommand(sub, rest, { version: pkg.version })
    return true
  }
  if (group === 'workspace' && sub === 'add') {
    await runWorkspaceAddCommand(rest, { version: pkg.version })
    return true
  }
  return false
}

async function main(): Promise<void> {
  const rawArgv = process.argv.slice(2)
  if (
    rawArgv.length > 0 &&
    (rawArgv[0] === 'key' || rawArgv[0] === 'auth' || rawArgv[0] === 'workspace')
  ) {
    if (rawArgv.includes('--help') || rawArgv.includes('-h')) {
      process.stdout.write(DAEMON_USAGE)
      return
    }
    const handled = await runSubcommand(rawArgv)
    if (!handled) throw new Error(`Unknown subcommand: ${rawArgv.slice(0, 2).join(' ')}`)
    return
  }

  const args = parseDaemonCliArgs(rawArgv)
  if (args.help) {
    process.stdout.write(DAEMON_USAGE)
    return
  }
  const useRendererUi = !args.noShell && args.ui === 'renderer'
  const shellDir =
    args.noShell || useRendererUi ? undefined : (args.shellDir ?? defaultShellDirFromBundle())
  const webUiDir = useRendererUi ? (args.webDir ?? defaultWebDirFromBundle()) : undefined

  const daemon = await startOpenPiDaemon({
    dataDir: args.dataDir,
    host: args.host,
    port: args.port,
    socketPath: args.socketPath,
    localAttachToken: args.localAttachToken,
    shellDir,
    webUiDir,
    workspaces: args.workspaces,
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

  const emitPairCode = (): void => {
    const pairing = daemon.auth.beginPairing()
    console.log(
      JSON.stringify({ event: 'pairing_code', code: pairing.code, expiresAt: pairing.expiresAt })
    )
  }
  if (args.printPairCode) emitPairCode()

  // Use SIGUSR2 (never SIGUSR1, which Node.js reserves for the V8 debugger inspector).
  const onPairSignal = (): void => {
    emitPairCode()
  }
  if (process.platform !== 'win32') process.on('SIGUSR2', onPairSignal)

  let shuttingDown = false
  const shutdown = (signal: string): void => {
    if (shuttingDown) return
    shuttingDown = true
    if (process.platform !== 'win32') process.off('SIGUSR2', onPairSignal)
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
