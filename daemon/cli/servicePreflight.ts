import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeAllowedOrigins, resolveDaemonBind } from '../bind'
import { readDaemonConfig, type DaemonConfig } from '../daemonConfig'
import { resolveHeadlessHostConfig } from '../hostConfig'
import { parseMasterKeyMaterial, readMasterKeyFile } from '../keyFile'
import { resolveConfiguredKeySource } from './pathsCommand'
import { parseServiceDataDir, serviceFilePath, type ServicePlatform } from './serviceFiles'

export type PreflightResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly errors: readonly string[] }

function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

export function resolveServiceDataDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  override?: string
): string {
  const trimmed = override?.trim()
  const effectiveEnv = trimmed ? { ...env, OPENPI_DATA_DIR: trimmed } : env
  return resolveHeadlessHostConfig({ env: effectiveEnv, platform }).dataDir
}

export function readInstalledServiceDataDir(
  platform: ServicePlatform,
  homeDir: string
): string | null {
  const filePath = serviceFilePath(platform, homeDir)
  if (!filePath) return null
  try {
    const parsed = parseServiceDataDir(platform, fs.readFileSync(filePath, 'utf8'))
    return parsed ? path.resolve(parsed) : null
  } catch {
    return null
  }
}

export function resolveEffectiveServiceDataDir(opts: {
  readonly env: NodeJS.ProcessEnv
  readonly platform: NodeJS.Platform
  readonly homeDir?: string
  readonly override?: string
}): string {
  if (opts.override?.trim() || opts.env.OPENPI_DATA_DIR?.trim()) {
    return resolveServiceDataDir(opts.env, opts.platform, opts.override)
  }
  if (opts.platform === 'darwin' || opts.platform === 'linux') {
    const homeDir = opts.homeDir ?? (opts.env.HOME || opts.env.USERPROFILE || os.homedir())
    const installed = readInstalledServiceDataDir(opts.platform, homeDir)
    if (installed) return installed
  }
  return resolveServiceDataDir(opts.env, opts.platform)
}

export function runServicePreflight(opts: {
  readonly repoRoot: string
  readonly dataDir: string
  readonly env: NodeJS.ProcessEnv
  readonly platform: NodeJS.Platform
}): PreflightResult {
  const errors: string[] = []
  const cliBundle = path.join(opts.repoRoot, 'out', 'cli', 'index.js')
  const daemonBundle = path.join(opts.repoRoot, 'out', 'daemon', 'index.js')
  if (!isRegularFile(cliBundle)) errors.push(`Missing CLI bundle: ${cliBundle} (run npm run build)`)
  if (!isRegularFile(daemonBundle)) {
    errors.push(`Missing daemon bundle: ${daemonBundle} (run npm run build)`)
  }
  let parsedConfig: DaemonConfig | null = null
  try {
    parsedConfig = readDaemonConfig(opts.dataDir, { platform: opts.platform })
  } catch (err) {
    errors.push(`Invalid daemon.json: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (parsedConfig) {
    try {
      const socketPath =
        parsedConfig.socketPath && !path.isAbsolute(parsedConfig.socketPath)
          ? path.resolve(opts.repoRoot, parsedConfig.socketPath)
          : parsedConfig.socketPath
      resolveDaemonBind({
        host: parsedConfig.host,
        port: parsedConfig.port,
        socketPath,
        allowNonLoopback: parsedConfig.allowNonLoopback,
        platform: opts.platform,
      })
      normalizeAllowedOrigins(parsedConfig.allowedOrigins)
      if (parsedConfig.localAttachToken && !parsedConfig.socketPath) {
        errors.push('Invalid daemon.json: localAttachToken requires socketPath')
      }
    } catch (err) {
      errors.push(`Invalid daemon.json: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const keySource = resolveConfiguredKeySource(opts.env, parsedConfig)
  if (keySource.kind === 'file') {
    try {
      const key = readMasterKeyFile(keySource.filePath, { platform: opts.platform })
      key.fill(0)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(`Master key (${keySource.source}) invalid: ${msg}`)
    }
  } else if (keySource.kind === 'env') {
    try {
      const key = parseMasterKeyMaterial((opts.env.OPENPI_MASTER_KEY ?? '').trim())
      key.fill(0)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(`OPENPI_MASTER_KEY invalid: ${msg}`)
    }
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors }
}

export function reportPreflightFailure(
  errors: readonly string[],
  writeErr: (line: string) => void
): number {
  writeErr('Preflight check failed:')
  for (const err of errors) writeErr(`  - ${err}`)
  return 1
}
