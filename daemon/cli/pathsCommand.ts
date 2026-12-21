import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readDataDirAndJsonFlags } from '../cliFlags'
import { resolveControlSocketPath } from '../controlSocket'
import { daemonConfigPath, readDaemonConfig, type DaemonConfig } from '../daemonConfig'
import { resolveHeadlessHostConfig } from '../hostConfig'
import { daemonLockPath } from '../lock'
import { errorCodeOf } from '../lockGuard'

export type ConfiguredKeySource =
  | {
      readonly kind: 'file'
      readonly source: 'OPENPI_KEY_FILE' | 'CREDENTIALS_DIRECTORY' | 'daemon.json:keyFile'
      readonly filePath: string
    }
  | { readonly kind: 'env'; readonly source: 'OPENPI_MASTER_KEY' }
  | { readonly kind: 'none' }

export function resolveConfiguredKeySource(
  env: NodeJS.ProcessEnv,
  config: DaemonConfig | null
): ConfiguredKeySource {
  const envKeyFile = env.OPENPI_KEY_FILE?.trim()
  if (envKeyFile) return { kind: 'file', source: 'OPENPI_KEY_FILE', filePath: envKeyFile }
  const credsDir = env.CREDENTIALS_DIRECTORY?.trim()
  if (credsDir) {
    const candidate = path.join(credsDir, 'openpi-master-key')
    try {
      fs.lstatSync(candidate)
      return { kind: 'file', source: 'CREDENTIALS_DIRECTORY', filePath: candidate }
    } catch (err) {
      if (errorCodeOf(err) !== 'ENOENT') {
        return { kind: 'file', source: 'CREDENTIALS_DIRECTORY', filePath: candidate }
      }
    }
  }
  if (config?.keyFile) {
    return { kind: 'file', source: 'daemon.json:keyFile', filePath: config.keyFile }
  }
  if (env.OPENPI_MASTER_KEY?.trim()) return { kind: 'env', source: 'OPENPI_MASTER_KEY' }
  return { kind: 'none' }
}

export interface PathsCommandOptions {
  readonly repoRoot: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly version?: string
  readonly stdout?: (line: string) => void
}

export interface OpenPiPaths {
  readonly repoRoot: string
  readonly cliBundle: string
  readonly daemonBundle: string
  readonly rendererDir: string
  readonly pwaDir: string
  readonly dataDir: string
  readonly daemonConfig: string
  readonly sqliteDb: string
  readonly daemonLock: string
  readonly controlSocket: string | null
  readonly keyFile: string | null
  readonly agentDir: string
  readonly sshKnownHosts: string
  readonly serviceFile: string | null
}

function defaultServiceFilePath(platform: NodeJS.Platform, homeDir: string): string | null {
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'LaunchAgents', 'com.openpi.daemon.plist')
  }
  if (platform === 'linux') {
    return path.join(homeDir, '.config', 'systemd', 'user', 'openpi-daemon.service')
  }
  return null
}

export function buildOpenPiPaths(
  repoRoot: string,
  opts: PathsCommandOptions,
  dataDirOverride?: string
): OpenPiPaths {
  const env = opts.env ?? process.env
  const platform = opts.platform ?? process.platform
  const effectiveEnv = dataDirOverride ? { ...env, OPENPI_DATA_DIR: dataDirOverride } : env
  const hostConfig = resolveHeadlessHostConfig({
    env: effectiveEnv,
    platform,
    version: opts.version,
  })
  const homeDir = env.HOME || env.USERPROFILE || os.homedir()
  let controlSocket: string | null = null
  try {
    controlSocket = resolveControlSocketPath(hostConfig.dataDir, {
      env,
      platform,
      createDir: false,
    })
  } catch {
    controlSocket = null
  }
  let config: DaemonConfig | null = null
  try {
    config = readDaemonConfig(hostConfig.dataDir, { platform })
  } catch {
    config = null
  }
  const keySource = resolveConfiguredKeySource(env, config)
  return {
    repoRoot,
    cliBundle: path.join(repoRoot, 'out', 'cli', 'index.js'),
    daemonBundle: path.join(repoRoot, 'out', 'daemon', 'index.js'),
    rendererDir: path.join(repoRoot, 'out', 'renderer'),
    pwaDir: path.join(repoRoot, 'out', 'pwa'),
    dataDir: hostConfig.dataDir,
    daemonConfig: daemonConfigPath(hostConfig.dataDir),
    sqliteDb: path.join(hostConfig.dataDir, 'openpi.sqlite'),
    daemonLock: daemonLockPath(hostConfig.dataDir),
    controlSocket,
    keyFile: keySource.kind === 'file' ? keySource.filePath : null,
    agentDir: hostConfig.agentDir,
    sshKnownHosts: path.join(hostConfig.dataDir, 'ssh_known_hosts'),
    serviceFile: defaultServiceFilePath(platform, homeDir),
  }
}

export function runPathsCommand(argv: readonly string[], opts: PathsCommandOptions): void {
  const writeOut = opts.stdout ?? ((line: string) => console.log(line))
  const { dataDir: override, json, rest } = readDataDirAndJsonFlags(argv)
  if (rest.length > 0) throw new Error('Usage: openpi paths [--data-dir <path>] [--json]')
  const paths = buildOpenPiPaths(opts.repoRoot, opts, override)
  if (json) {
    writeOut(JSON.stringify(paths))
    return
  }
  const rows: Array<[string, string]> = [
    ['repoRoot', paths.repoRoot],
    ['cliBundle', paths.cliBundle],
    ['daemonBundle', paths.daemonBundle],
    ['rendererDir', paths.rendererDir],
    ['pwaDir', paths.pwaDir],
    ['dataDir', paths.dataDir],
    ['daemonConfig', paths.daemonConfig],
    ['sqliteDb', paths.sqliteDb],
    ['daemonLock', paths.daemonLock],
    ['controlSocket', paths.controlSocket ?? '(unavailable)'],
    ['keyFile', paths.keyFile ?? '(not configured)'],
    ['agentDir', paths.agentDir],
    ['sshKnownHosts', paths.sshKnownHosts],
    ['serviceFile', paths.serviceFile ?? '(unsupported)'],
  ]
  writeOut(rows.map(([k, v]) => `${k.padEnd(15)} ${v}`).join('\n'))
}
