import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pkg from '../../package.json' with { type: 'json' }
import { runAttachCommand, runMigrateKeyCommand } from './attachAndMigrate'
import { runBackupCommand, runRestoreCommand } from './backupCommand'
import { runConfigCommand } from './configCommand'
import { runDoctorCommand } from './doctorCommand'
import { loadBundledDaemonEntry } from './loadDaemonEntry'
import { runPathsCommand } from './pathsCommand'
import { runDevicesCommand, runWorkspaceCommand } from './resourceCommands'
import { runLogsCommand } from './serviceLogs'
import { runServiceCommand } from './serviceOps'
import { runPairCommand, runStatusCommand, runStopCommand } from './statusAndPair'

export const OPENPI_USAGE = `Usage: openpi <command> [options]

Everyday CLI for OpenPi headless daemon and desktop thin-shell (source checkout).

Lifecycle & Pairing:
  daemon [flags]                         Run the daemon in the foreground
  start [--data-dir <path>]              Preflight and start the installed OS service
  restart [--if-running] [--data-dir <path>]  Preflight before restarting the OS service
  logs [-f] [-n <lines>] [--data-dir <path>]  Read or follow daemon.log
  service <install [--dry-run]|start|stop|restart [--if-running]|status [--json]|logs|uninstall>
  status [--data-dir <path>] [--json]    Inspect live daemon status
  stop [--wait <s>] [--data-dir <path>]  Stop the running daemon and wait for exit
  pair [--qr] [--open] [--url <origin>]  Mint a 6-digit pairing code (QR encodes bare origin only)
       [--data-dir <path>] [--json]

Configuration & Resources:
  config show [--data-dir <path>] [--json]
  config set <key> <value> [--data-dir <path>]
  key init [--key-file <path>] [--data-dir <path>]
  auth set-key <provider> [--data-dir <path>]     (reads key from stdin only)
  auth import [--overwrite] [--data-dir <path>]
  auth list [--data-dir <path>] [--json]
  workspace add <path> [--data-dir <path>]
  workspace list [--data-dir <path>] [--json]
  devices list [--data-dir <path>] [--json]
  devices revoke <device-id> [--data-dir <path>]

Desktop & Diagnostics:
  attach [<url|unix://path>] [--data-dir <path>] [--token-file <path>]
  backup <dest-dir> [--data-dir <path>] [--include-key] [--json]
  restore <backup-dir> [--data-dir <path>] [--force] [--skip-key] [--json]
  migrate-key <key-file> [--data-dir <path>]
  paths [--data-dir <path>] [--json]
  doctor [--data-dir <path>] [--json]
  version
  help
`

function repoRootFromBundle(): string {
  // Bundle lives at <repo>/out/cli/index.js.
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const [command, sub, ...rest] = argv
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    process.stdout.write(OPENPI_USAGE)
    return 0
  }
  if (command === 'version' || command === '--version' || command === '-v') {
    console.log(pkg.version)
    return 0
  }
  if (
    command !== 'daemon' &&
    (sub === '--help' || sub === '-h' || rest.includes('--help') || rest.includes('-h'))
  ) {
    process.stdout.write(OPENPI_USAGE)
    return 0
  }

  const repoRoot = repoRootFromBundle()
  switch (command) {
    case 'daemon': {
      const entry = await loadBundledDaemonEntry()
      await entry.runDaemonEntry(argv.slice(1))
      return 0
    }
    case 'status':
      return runStatusCommand(argv.slice(1), { version: pkg.version })
    case 'start':
      return runServiceCommand(['start', ...argv.slice(1)], { repoRoot })
    case 'restart':
      return runServiceCommand(['restart', ...argv.slice(1)], { repoRoot })
    case 'logs':
      return runLogsCommand(argv.slice(1))
    case 'service':
      return runServiceCommand(argv.slice(1), { repoRoot })
    case 'stop':
      await runStopCommand(argv.slice(1), { version: pkg.version })
      return 0
    case 'pair':
      await runPairCommand(argv.slice(1), { version: pkg.version })
      return 0
    case 'config':
      runConfigCommand(sub, rest)
      return 0
    case 'devices':
      await runDevicesCommand(sub, rest, {
        version: pkg.version,
        loadDaemon: loadBundledDaemonEntry,
      })
      return 0
    case 'workspace':
      await runWorkspaceCommand(sub, rest, {
        version: pkg.version,
        loadDaemon: loadBundledDaemonEntry,
      })
      return 0
    case 'key':
    case 'auth': {
      const entry = await loadBundledDaemonEntry()
      const handled = await entry.runDaemonOfflineCommand(argv)
      if (!handled) {
        process.stderr.write(`Unknown subcommand: ${argv.slice(0, 2).join(' ')}\n`)
        process.stderr.write(OPENPI_USAGE)
        return 2
      }
      return 0
    }
    case 'attach':
      await runAttachCommand(argv.slice(1), { repoRoot })
      return 0
    case 'backup':
      return runBackupCommand(argv.slice(1), { version: pkg.version })
    case 'restore':
      return runRestoreCommand(argv.slice(1), { version: pkg.version })
    case 'migrate-key':
      return runMigrateKeyCommand(argv.slice(1), { repoRoot })
    case 'paths':
      runPathsCommand(argv.slice(1), { repoRoot, version: pkg.version })
      return 0
    case 'doctor':
      return runDoctorCommand(argv.slice(1), { repoRoot, version: pkg.version })
    default:
      process.stderr.write(`Unknown command: ${command}\n\n${OPENPI_USAGE}`)
      return 2
  }
}

main()
  .then((code) => {
    if (code !== 0) process.exitCode = code
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`${message}\n`)
    process.exitCode = message.startsWith('Usage:') ? 2 : 1
  })
