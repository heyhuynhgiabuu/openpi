import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readDataDirAndJsonFlags } from '../cliFlags'
import { readDataDirEnv } from '../envVars'
import { inspectDaemonLock } from '../lock'
import { rotateLogIfStopped } from '../logRotation'
import {
  defaultServiceRunner,
  isServiceRunning,
  isSystemdServiceStopped,
  loadInstalledService,
  queryServiceState,
  restartServiceBackend,
  startServiceBackend,
  stopServiceBackend,
  unloadServiceBackend,
  type BackendCtx,
  type ServiceRunner,
} from './serviceBackends'
import {
  canonicalizePath,
  sanitizeServicePathEnv,
  serviceFilePath,
  serviceLogPath,
  serviceMatchesRepo,
  SYSTEMD_UNIT,
} from './serviceFiles'
import { installServiceFiles, removeServiceFile } from './serviceInstall'
import { handleLegacyUninstall, inspectLegacyService } from './serviceLegacy'
import { runLogsCommand } from './serviceLogs'
import {
  readInstalledServiceDataDir,
  reportPreflightFailure,
  resolveServiceDataDir,
  runServicePreflight,
} from './servicePreflight'

export interface ServiceOptions {
  readonly repoRoot: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly homeDir?: string
  readonly uid?: number
  readonly runner?: ServiceRunner
  readonly sleepMs?: (ms: number) => void
  readonly stdout?: (line: string) => void
  readonly stderr?: (line: string) => void
  readonly tailFn?: (logPath: string, lines: number) => number
}

const SERVICE_USAGE =
  'Usage: coca service <install [--dry-run] | start | stop | restart [--if-running] | status [--json] | logs [-f] [-n <lines>] | uninstall [--legacy]>'

function handleInstall(
  rest: readonly string[],
  ctx: BackendCtx,
  homeDir: string,
  dataDir: string,
  env: NodeJS.ProcessEnv,
  repoRoot: string
): number {
  const dryRun = rest.includes('--dry-run')
  const unknown = rest.filter((arg) => arg !== '--dry-run')
  if (unknown.length > 0) {
    ctx.writeErr(`Unknown option for 'coca service install': ${unknown[0]}`)
    return 2
  }
  const legacy = inspectLegacyService({ platform: ctx.platform, homeDir, runner: ctx.runner })
  const legacyActive = Boolean(legacy && (legacy.installed || legacy.loaded))
  if (legacyActive && legacy) {
    const legacyDetail = legacy.dataDir ? ` (dataDir: ${legacy.dataDir})` : ''
    const msg = `Legacy OpenPi service is still installed/loaded at ${legacy.filePath}${legacyDetail}; it may conflict on the same port. Run 'coca service uninstall --legacy' first.`
    if (dryRun) {
      ctx.writeErr(`Warning: ${msg}`)
    } else {
      ctx.writeErr(msg)
      return 1
    }
  }
  if (!dryRun) {
    // Validate against the empty service env (units pass only --data-dir and PATH, never shell secrets).
    const pre = runServicePreflight({ repoRoot, dataDir, env: {}, platform: ctx.platform })
    if (!pre.ok) return reportPreflightFailure(pre.errors, ctx.writeErr)
  }
  const result = installServiceFiles({
    platform: ctx.platform,
    homeDir,
    dryRun,
    spec: {
      repoRoot,
      dataDir,
      nodePath: process.execPath,
      pathEnv: sanitizeServicePathEnv(env.PATH, process.execPath),
    },
  })
  if (dryRun) {
    ctx.writeOut(`# Service file: ${result.filePath}`)
    ctx.writeOut(`# Log file (0600): ${result.logPath}`)
    ctx.writeOut(result.content.trimEnd())
    return 0
  }
  ctx.writeOut(`Wrote service file: ${result.filePath}`)
  ctx.writeOut(`Daemon log (0600): ${result.logPath}`)
  return loadInstalledService(ctx)
}

function handleRestart(
  ifRunning: boolean,
  ctx: BackendCtx,
  dataDir: string,
  repoRoot: string
): number {
  if (!fs.existsSync(ctx.filePath)) {
    if (ifRunning) return 2
    ctx.writeErr(
      `Coca background service is not installed (${ctx.filePath}). Run 'coca service install' first.`
    )
    return 1
  }
  if (ifRunning) {
    const content = fs.readFileSync(ctx.filePath, 'utf8')
    if (!serviceMatchesRepo(ctx.platform, content, repoRoot) || !isServiceRunning(ctx)) return 2
  }
  // Always run preflight with the service's empty env BEFORE stopping/restarting a live daemon.
  const pre = runServicePreflight({ repoRoot, dataDir, env: {}, platform: ctx.platform })
  if (!pre.ok) return reportPreflightFailure(pre.errors, ctx.writeErr)
  return restartServiceBackend(ctx, ifRunning)
}

export function runServiceCommand(argv: readonly string[], options: ServiceOptions): number {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const writeOut = options.stdout ?? ((line: string) => console.log(line))
  const writeErr = options.stderr ?? ((line: string) => console.error(line))
  if (platform !== 'darwin' && platform !== 'linux') {
    writeErr(`Background service management is supported on macOS and Linux (not ${platform}).`)
    return 1
  }
  const [sub, ...rawRest] = argv
  if (sub === 'logs') return runLogsCommand(rawRest, options)
  const homeDir = options.homeDir ?? (env.HOME || env.USERPROFILE || os.homedir())
  const filePath = serviceFilePath(platform, homeDir)
  if (!filePath) return 1
  const ctx: BackendCtx = {
    platform,
    filePath,
    uid: options.uid ?? process.getuid?.(),
    runner: options.runner ?? defaultServiceRunner,
    sleepMs: options.sleepMs,
    writeOut,
    writeErr,
  }
  const { dataDir: override, json, rest } = readDataDirAndJsonFlags(rawRest)
  const effectiveEnv = options.homeDir ? { ...env, HOME: homeDir } : env
  const unitFallbackDataDir = resolveServiceDataDir(effectiveEnv, platform, override)
  const resolveUnitDataDir = (): string | null => {
    const installed = readInstalledServiceDataDir(platform, homeDir)
    if (!installed) return unitFallbackDataDir
    const hasExplicitOverride = Boolean(override?.trim() || readDataDirEnv(env))
    if (hasExplicitOverride) {
      const requested = resolveServiceDataDir(effectiveEnv, platform, override)
      if (canonicalizePath(requested) !== canonicalizePath(installed)) {
        writeErr(
          `Installed service uses --data-dir ${installed}; re-run 'coca service install --data-dir ${requested}' to switch directories.`
        )
        return null
      }
    }
    return path.resolve(installed)
  }

  if (sub === 'install') {
    if (json) {
      writeErr(`Unknown option for 'coca service install': --json`)
      return 2
    }
    const installDataDir = resolveServiceDataDir(effectiveEnv, platform, override)
    return handleInstall(rest, ctx, homeDir, installDataDir, effectiveEnv, options.repoRoot)
  }
  if (sub === 'start') {
    if (rest.length > 0 || json) {
      writeErr(`Unknown option for 'coca start': ${json ? '--json' : rest[0]}`)
      return 2
    }
    if (!fs.existsSync(filePath)) {
      writeErr(
        `Coca background service is not installed (${filePath}). Run 'coca service install' first.`
      )
      return 1
    }
    const unitDataDir = resolveUnitDataDir()
    if (!unitDataDir) return 1
    const pre = runServicePreflight({
      repoRoot: options.repoRoot,
      dataDir: unitDataDir,
      env: {},
      platform,
    })
    if (!pre.ok) return reportPreflightFailure(pre.errors, writeErr)
    const isStopped =
      platform === 'linux' ? isSystemdServiceStopped(ctx).stopped : !isServiceRunning(ctx)
    if (inspectDaemonLock(unitDataDir).status !== 'live' && isStopped) {
      rotateLogIfStopped(serviceLogPath(unitDataDir), { platform })
    }
    return startServiceBackend(ctx)
  }
  if (sub === 'stop') {
    if (rest.length > 0 || json) {
      writeErr(`Unknown option for 'coca service stop': ${json ? '--json' : rest[0]}`)
      return 2
    }
    if (!fs.existsSync(filePath)) {
      writeOut(`Coca background service is not installed (${filePath}).`)
      return 0
    }
    return stopServiceBackend(ctx)
  }
  if (sub === 'restart') {
    const unknown = rest.filter((arg) => arg !== '--if-running')
    if (json || unknown.length > 0) {
      writeErr(`Unknown option for 'coca restart': ${json ? '--json' : unknown[0]}`)
      return 2
    }
    const unitDataDir = resolveUnitDataDir()
    if (!unitDataDir) return 1
    return handleRestart(rest.includes('--if-running'), ctx, unitDataDir, options.repoRoot)
  }
  if (sub === 'uninstall') {
    const legacy = rest.includes('--legacy')
    const unknown = rest.filter((arg) => arg !== '--legacy')
    if (unknown.length > 0 || json) {
      writeErr(`Unknown option for 'coca service uninstall': ${json ? '--json' : unknown[0]}`)
      return 2
    }
    if (legacy) {
      return handleLegacyUninstall({
        platform,
        homeDir,
        repoRoot: options.repoRoot,
        uid: ctx.uid,
        runner: ctx.runner,
        writeOut,
        writeErr,
      })
    }
    if (!unloadServiceBackend(ctx)) return 1
    const { removed } = removeServiceFile(platform, homeDir)
    if (platform === 'linux') ctx.runner('systemctl', ['--user', 'daemon-reload'])
    writeOut(removed ? `Removed service file: ${filePath}` : `No service file found at ${filePath}`)
    return 0
  }
  if (sub === 'status') {
    if (rest.length > 0) {
      writeErr(`Unknown option for 'coca service status': ${rest[0]}`)
      return 2
    }
    const installed = fs.existsSync(filePath)
    const unitDataDir = readInstalledServiceDataDir(platform, homeDir) ?? unitFallbackDataDir
    const logPath = serviceLogPath(unitDataDir)
    const state = installed ? queryServiceState(ctx) : 'not_installed'
    if (json) {
      writeOut(JSON.stringify({ platform, installed, state, serviceFile: filePath, logPath }))
    } else {
      writeOut(`Service file: ${installed ? filePath : `not installed (${filePath})`}`)
      writeOut(`Daemon log:   ${logPath}`)
      writeOut(`Status:       ${state} (${platform === 'linux' ? SYSTEMD_UNIT : 'launchd'})`)
    }
    return 0
  }
  writeErr(SERVICE_USAGE)
  return 2
}
