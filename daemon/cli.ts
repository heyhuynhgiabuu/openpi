import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pkg from '../package.json' with { type: 'json' }
import { formatUrlHost } from './bind'
import { resolveCfAccessPair } from './cfAccess'
import { DAEMON_USAGE, parseDaemonCliArgsWithExplicit } from './cliArgs'
import { runAuthCommand, runKeyInitCommand, runWorkspaceAddCommand } from './cliCommands'
import { runDevicesOfflineCommand, runWorkspaceListOffline } from './cliOfflineCommands'
import { readDaemonConfig } from './daemonConfig'
import { withDataDirOverride } from './envVars'
import { resolveHeadlessHostConfig } from './hostConfig'
import { attachLogRotationObserver } from './logObserver'
import { startOpenPiDaemon } from './runtime'

function defaultWebDirFromBundle(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../renderer')
}

function isDirectEntry(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const resolvedEntry = fs.realpathSync.native(entry)
    const resolvedSelf = fs.realpathSync.native(fileURLToPath(import.meta.url))
    return process.platform === 'win32'
      ? resolvedEntry.toLowerCase() === resolvedSelf.toLowerCase()
      : resolvedEntry === resolvedSelf
  } catch {
    return false
  }
}

export async function runDaemonOfflineCommand(argv: readonly string[]): Promise<boolean> {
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
  if (group === 'workspace' && sub === 'list') {
    await runWorkspaceListOffline(rest, { version: pkg.version })
    return true
  }
  if (group === 'devices') {
    await runDevicesOfflineCommand(sub, rest, { version: pkg.version })
    return true
  }
  return false
}

export async function runDaemonEntry(rawArgv: readonly string[] = []): Promise<void> {
  if (
    rawArgv.length > 0 &&
    (rawArgv[0] === 'key' ||
      rawArgv[0] === 'auth' ||
      rawArgv[0] === 'workspace' ||
      rawArgv[0] === 'devices')
  ) {
    if (rawArgv.includes('--help') || rawArgv.includes('-h')) {
      process.stdout.write(DAEMON_USAGE)
      return
    }
    const handled = await runDaemonOfflineCommand(rawArgv)
    if (!handled) throw new Error(`Unknown subcommand: ${rawArgv.slice(0, 2).join(' ')}`)
    return
  }

  const { args, explicitFlags } = parseDaemonCliArgsWithExplicit(rawArgv, {
    deferSocketCheck: true,
  })
  if (args.help) {
    process.stdout.write(DAEMON_USAGE)
    return
  }
  const effectiveEnv = args.dataDir ? withDataDirOverride(process.env, args.dataDir) : process.env
  const hostConfig = resolveHeadlessHostConfig({ env: effectiveEnv, version: pkg.version })
  const cfg = readDaemonConfig(hostConfig.dataDir)

  const socketPath = explicitFlags.has('socketPath')
    ? args.socketPath
    : explicitFlags.has('host')
      ? undefined
      : cfg?.socketPath
  const host = explicitFlags.has('host')
    ? args.host
    : explicitFlags.has('socketPath')
      ? undefined
      : cfg?.host
  const port = explicitFlags.has('port') ? args.port : cfg?.port
  const localPort = explicitFlags.has('localPort') ? args.localPort : cfg?.localPort
  const localSocketPath = explicitFlags.has('localSocketPath')
    ? args.localSocketPath
    : cfg?.localSocketPath
  const localAttachToken = explicitFlags.has('localAttachToken')
    ? args.localAttachToken
    : socketPath
      ? (cfg?.localAttachToken ?? false)
      : false
  if (localAttachToken && !socketPath) {
    throw new Error('--local-attach-token requires --socket')
  }
  const noShell = explicitFlags.has('noShell') ? args.noShell : (cfg?.noShell ?? false)
  const webDirFlag = explicitFlags.has('webDir') ? args.webDir : cfg?.webDir
  const ui = explicitFlags.has('ui') ? args.ui : (cfg?.ui ?? 'renderer')
  const allowNonLoopback = explicitFlags.has('allowNonLoopback')
    ? args.allowNonLoopback
    : (cfg?.allowNonLoopback ?? false)
  const trustProxy = explicitFlags.has('trustProxy') ? args.trustProxy : (cfg?.trustProxy ?? false)
  const allowedOrigins = explicitFlags.has('allowedOrigins')
    ? args.allowedOrigins
    : (cfg?.allowedOrigins ?? [])
  const controlEnabled = explicitFlags.has('controlEnabled')
    ? args.controlEnabled
    : (cfg?.controlEnabled ?? false)
  const cfAccess = resolveCfAccessPair(cfg?.cfAccessTeam, cfg?.cfAccessAud)
  const preview =
    cfg?.previewPort !== undefined && cfg.previewBaseDomain
      ? {
          port: cfg.previewPort,
          baseDomain: cfg.previewBaseDomain,
          cfAccess: cfg.previewCfAccessAud
            ? resolveCfAccessPair(cfg.cfAccessTeam, cfg.previewCfAccessAud)
            : undefined,
        }
      : undefined

  const useRendererUi = !noShell && ui === 'renderer'
  const uiMode: 'renderer' | 'none' = useRendererUi ? 'renderer' : 'none'
  const webUiDir = useRendererUi ? (webDirFlag ?? defaultWebDirFromBundle()) : undefined

  let shuttingDown = false
  let logObserver: ReturnType<typeof attachLogRotationObserver> | null = null
  let daemonRef: Awaited<ReturnType<typeof startOpenPiDaemon>> | null = null
  const onPairSignal = (): void => {
    if (!daemonRef) return
    const pairing = daemonRef.auth.beginPairing()
    console.log(
      JSON.stringify({ event: 'pairing_code', code: pairing.code, expiresAt: pairing.expiresAt })
    )
  }
  const shutdown = (signal: string): void => {
    if (shuttingDown) return
    shuttingDown = true
    if (process.platform !== 'win32') process.off('SIGUSR2', onPairSignal)
    console.log(JSON.stringify({ event: 'shutting_down', signal }))
    const active = daemonRef
    if (!active) {
      logObserver?.dispose()
      process.exitCode = 0
      return
    }
    void active
      .stop()
      .then(() => {
        process.exitCode = 0
      })
      .catch((error) => {
        console.error(error instanceof Error ? error.message : String(error))
        process.exitCode = 1
      })
      .finally(() => {
        logObserver?.dispose()
      })
  }

  logObserver = attachLogRotationObserver(path.join(hostConfig.dataDir, 'daemon.log'))
  let daemon: Awaited<ReturnType<typeof startOpenPiDaemon>>
  try {
    daemon = await startOpenPiDaemon({
      dataDir: hostConfig.dataDir,
      host,
      port,
      socketPath,
      localPort,
      localSocketPath,
      preview,
      localAttachToken,
      webUiDir,
      uiMode,
      workspaces: args.workspaces,
      allowNonLoopback,
      trustProxy,
      allowedOrigins,
      cfAccess,
      controlEnabled,
      keyFile: cfg?.keyFile,
      version: pkg.version,
      onExternalStop: () => shutdown('control_stop'),
    })
  } catch (error) {
    logObserver.dispose()
    throw error
  }
  daemonRef = daemon

  const endpoint = daemon.socketPath
    ? `unix://${daemon.socketPath}`
    : `http://${formatUrlHost(daemon.bind.kind === 'tcp' ? daemon.bind.host : '127.0.0.1')}:${daemon.port}`
  const listeningEvent: Record<string, unknown> = {
    event: 'listening',
    pid: process.pid,
    endpoint,
    port: daemon.port,
    dataDir: daemon.hostConfig.dataDir,
    cipherSource: daemon.cipherSource,
    version: daemon.hostConfig.version,
  }
  if (daemon.localPort !== undefined) {
    listeningEvent.localPort = daemon.localPort
    listeningEvent.localEndpoint = `http://127.0.0.1:${daemon.localPort}`
  }
  if (daemon.localSocketPath) listeningEvent.localSocketPath = daemon.localSocketPath
  if (daemon.previewPort !== undefined) listeningEvent.previewPort = daemon.previewPort
  if (daemon.controlSocketPath) listeningEvent.controlSocketPath = daemon.controlSocketPath
  console.log(JSON.stringify(listeningEvent))

  if (args.printPairCode) onPairSignal()

  // Use SIGUSR2 (never SIGUSR1, which Node.js reserves for the V8 debugger inspector).
  if (process.platform !== 'win32') process.on('SIGUSR2', onPairSignal)
  process.once('SIGINT', () => shutdown('SIGINT'))
  process.once('SIGTERM', () => shutdown('SIGTERM'))
}

if (isDirectEntry()) {
  runDaemonEntry(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
