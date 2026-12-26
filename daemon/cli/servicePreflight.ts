import fs from 'node:fs'
import path from 'node:path'
import { normalizeAllowedOrigins, resolveDaemonBind } from '../bind'
import { readDaemonConfig, type DaemonConfig } from '../daemonConfig'
import { resolveReservedSocketPaths, validateLocalListeners } from '../localListeners'
import { readMasterKeyEnvMeta } from '../envVars'
import { parseMasterKeyMaterial, readMasterKeyFile } from '../keyFile'
import { resolveConfiguredKeySource } from './pathsCommand'
export {
  readInstalledServiceDataDir,
  resolveEffectiveServiceDataDir,
  resolveServiceDataDir,
} from './serviceDataDir'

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
      const primaryBind = resolveDaemonBind({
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
      if (parsedConfig.localPort !== undefined || parsedConfig.localSocketPath !== undefined) {
        const reserved = resolveReservedSocketPaths(opts.dataDir, {
          env: opts.env,
          platform: opts.platform,
          includeControl: true,
        })
        validateLocalListeners({
          localPort: parsedConfig.localPort,
          localSocketPath: parsedConfig.localSocketPath,
          primaryBind,
          ...reserved,
          platform: opts.platform,
          requireParentDirExists: false,
        })
      }
      if (parsedConfig.previewPort !== undefined && parsedConfig.previewPort > 0) {
        if (primaryBind.kind === 'tcp' && parsedConfig.previewPort === primaryBind.port) {
          errors.push(
            `Invalid daemon.json: previewPort (${parsedConfig.previewPort}) must not collide with primary port (${primaryBind.port})`
          )
        }
        if (
          parsedConfig.localPort !== undefined &&
          parsedConfig.localPort > 0 &&
          parsedConfig.previewPort === parsedConfig.localPort
        ) {
          errors.push(
            `Invalid daemon.json: previewPort (${parsedConfig.previewPort}) must not collide with localPort (${parsedConfig.localPort})`
          )
        }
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
    const meta = readMasterKeyEnvMeta(opts.env)
    try {
      const key = parseMasterKeyMaterial(meta?.value ?? '')
      key.fill(0)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(`${keySource.source} invalid: ${msg}`)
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
