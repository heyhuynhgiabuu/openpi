import fs from 'node:fs'
import path from 'node:path'
import { errorCodeOf } from './lockGuard'

export type KeyFileEnvSource = 'COCA_KEY_FILE' | 'OPENPI_KEY_FILE'
export type MasterKeyEnvSource = 'COCA_MASTER_KEY' | 'OPENPI_MASTER_KEY'
export type ControlSocketEnvSource = 'COCA_CONTROL_SOCKET' | 'OPENPI_CONTROL_SOCKET'

export interface SourcedEnvValue<S extends string> {
  readonly source: S
  readonly value: string
}

export function readDataDirEnv(env: NodeJS.ProcessEnv): string | undefined {
  return env.COCA_DATA_DIR?.trim() || env.OPENPI_DATA_DIR?.trim() || undefined
}

export function withDataDirOverride(env: NodeJS.ProcessEnv, dataDir: string): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env, COCA_DATA_DIR: dataDir }
  delete next.OPENPI_DATA_DIR
  return next
}

export function readKeyFileEnv(
  env: NodeJS.ProcessEnv
): { readonly source: KeyFileEnvSource; readonly filePath: string } | null {
  const coca = env.COCA_KEY_FILE?.trim()
  if (coca) return { source: 'COCA_KEY_FILE', filePath: coca }
  const openpi = env.OPENPI_KEY_FILE?.trim()
  if (openpi) return { source: 'OPENPI_KEY_FILE', filePath: openpi }
  return null
}

/**
 * Checks `CREDENTIALS_DIRECTORY/coca-master-key`, falling back to `openpi-master-key`.
 * Non-`ENOENT` `lstatSync` errors are treated as present so the caller's read fails closed.
 */
export function resolveCredentialsDirKeyFile(env: NodeJS.ProcessEnv): string | null {
  const credsDir = env.CREDENTIALS_DIRECTORY?.trim()
  if (!credsDir) return null
  for (const fileName of ['coca-master-key', 'openpi-master-key'] as const) {
    const candidate = path.join(credsDir, fileName)
    try {
      fs.lstatSync(candidate)
      return candidate
    } catch (err) {
      if (errorCodeOf(err) !== 'ENOENT') return candidate
    }
  }
  return null
}

export function readMasterKeyEnvMeta(
  env: NodeJS.ProcessEnv
): SourcedEnvValue<MasterKeyEnvSource> | null {
  const coca = env.COCA_MASTER_KEY?.trim()
  if (coca) return { source: 'COCA_MASTER_KEY', value: coca }
  const openpi = env.OPENPI_MASTER_KEY?.trim()
  if (openpi) return { source: 'OPENPI_MASTER_KEY', value: openpi }
  return null
}

/** Snapshots the winning master key env var and unconditionally erases both legacy and new keys. */
export function takeMasterKeyEnv(env: NodeJS.ProcessEnv): string | undefined {
  const coca = env.COCA_MASTER_KEY
  const openpi = env.OPENPI_MASTER_KEY
  delete env.COCA_MASTER_KEY
  delete env.OPENPI_MASTER_KEY
  if (typeof coca === 'string' && coca.trim().length > 0) return coca
  if (typeof openpi === 'string' && openpi.trim().length > 0) return openpi
  return undefined
}

/** Snapshots the winning backup passphrase env var and unconditionally erases both legacy and new keys. */
export function takeBackupPassphraseEnv(env: NodeJS.ProcessEnv): string | undefined {
  const coca = env.COCA_BACKUP_PASSPHRASE
  const openpi = env.OPENPI_BACKUP_PASSPHRASE
  delete env.COCA_BACKUP_PASSPHRASE
  delete env.OPENPI_BACKUP_PASSPHRASE
  if (coca !== undefined) return coca
  return openpi
}

export function readControlSocketEnv(
  env: NodeJS.ProcessEnv
): SourcedEnvValue<ControlSocketEnvSource> | null {
  const coca = env.COCA_CONTROL_SOCKET?.trim()
  if (coca) return { source: 'COCA_CONTROL_SOCKET', value: coca }
  const openpi = env.OPENPI_CONTROL_SOCKET?.trim()
  if (openpi) return { source: 'OPENPI_CONTROL_SOCKET', value: openpi }
  return null
}

export function readReleaseChannelEnv(env: NodeJS.ProcessEnv): string | undefined {
  return env.COCA_RELEASE_CHANNEL?.trim() || env.OPENPI_RELEASE_CHANNEL?.trim() || undefined
}

export function readSandboxFailClosed(env: NodeJS.ProcessEnv): boolean {
  const raw = (
    env.COCA_SANDBOX_FAIL_CLOSED?.trim() ||
    env.OPENPI_SANDBOX_FAIL_CLOSED?.trim() ||
    ''
  ).toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on'
}
