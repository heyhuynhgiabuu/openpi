import fs from 'node:fs'
import path from 'node:path'
import { errorCodeOf } from './lockGuard'

export type KeyFileEnvSource = 'COCA_KEY_FILE'
export type MasterKeyEnvSource = 'COCA_MASTER_KEY'
export type ControlSocketEnvSource = 'COCA_CONTROL_SOCKET'

export interface SourcedEnvValue<S extends string> {
  readonly source: S
  readonly value: string
}

export function readDataDirEnv(env: NodeJS.ProcessEnv): string | undefined {
  return env.COCA_DATA_DIR?.trim() || undefined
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
  return null
}

/**
 * Checks `CREDENTIALS_DIRECTORY/coca-master-key`.
 * Non-`ENOENT` `lstatSync` errors are treated as present so the caller's read fails closed.
 */
export function resolveCredentialsDirKeyFile(env: NodeJS.ProcessEnv): string | null {
  const credsDir = env.CREDENTIALS_DIRECTORY?.trim()
  if (!credsDir) return null
  const candidate = path.join(credsDir, 'coca-master-key')
  try {
    fs.lstatSync(candidate)
    return candidate
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') return candidate
  }
  return null
}

export function readMasterKeyEnvMeta(
  env: NodeJS.ProcessEnv
): SourcedEnvValue<MasterKeyEnvSource> | null {
  const coca = env.COCA_MASTER_KEY?.trim()
  if (coca) return { source: 'COCA_MASTER_KEY', value: coca }
  return null
}

/** Snapshots `COCA_MASTER_KEY` and unconditionally erases both current and legacy key env vars. */
export function takeMasterKeyEnv(env: NodeJS.ProcessEnv): string | undefined {
  const coca = env.COCA_MASTER_KEY
  delete env.COCA_MASTER_KEY
  delete env.OPENPI_MASTER_KEY
  if (typeof coca === 'string' && coca.trim().length > 0) return coca
  return undefined
}

/** Snapshots `COCA_BACKUP_PASSPHRASE` and unconditionally erases both current and legacy passphrase env vars. */
export function takeBackupPassphraseEnv(env: NodeJS.ProcessEnv): string | undefined {
  const coca = env.COCA_BACKUP_PASSPHRASE
  delete env.COCA_BACKUP_PASSPHRASE
  delete env.OPENPI_BACKUP_PASSPHRASE
  return coca
}

export function readControlSocketEnv(
  env: NodeJS.ProcessEnv
): SourcedEnvValue<ControlSocketEnvSource> | null {
  const coca = env.COCA_CONTROL_SOCKET?.trim()
  if (coca) return { source: 'COCA_CONTROL_SOCKET', value: coca }
  return null
}

export function readReleaseChannelEnv(env: NodeJS.ProcessEnv): string | undefined {
  return env.COCA_RELEASE_CHANNEL?.trim() || undefined
}

export function readSandboxFailClosed(env: NodeJS.ProcessEnv): boolean {
  const raw = (env.COCA_SANDBOX_FAIL_CLOSED?.trim() || '').toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on'
}
