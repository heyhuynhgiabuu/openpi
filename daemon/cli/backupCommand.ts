import path from 'node:path'
import { assertBackupPassphrase, MIN_BACKUP_PASSPHRASE_LENGTH } from '../backupCrypto'
import { createBackup } from '../backupCore'
import { readAndValidateManifest } from '../backupManifest'
import { restoreBackup } from '../backupRestore'
import { takeFlagValue } from '../cliFlags'
import { resolveHeadlessHostConfig } from '../hostConfig'

export interface BackupCliOptions {
  readonly version: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly stdout?: (line: string) => void
  readonly stderr?: (line: string) => void
}

async function promptHiddenPassphrase(promptText: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new Error('Set OPENPI_BACKUP_PASSPHRASE when running without an interactive terminal.')
  }
  return await new Promise<string>((resolve, reject) => {
    const stdin = process.stdin
    const wasRaw = stdin.isRaw
    let value = ''
    process.stderr.write(promptText)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')

    const cleanup = (): void => {
      stdin.removeListener('data', onData)
      stdin.removeListener('end', onEnd)
      stdin.removeListener('error', onError)
      stdin.setRawMode(wasRaw)
      stdin.pause()
    }
    const onEnd = (): void => {
      cleanup()
      process.stderr.write('\n')
      reject(new Error('Cancelled.'))
    }
    const onError = (err: Error): void => {
      cleanup()
      process.stderr.write('\n')
      reject(err)
    }

    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup()
          process.stderr.write('\n')
          resolve(value)
          return
        }
        if (ch === '\u0003' || ch === '\u0004') {
          cleanup()
          process.stderr.write('\n')
          reject(new Error('Cancelled.'))
          return
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1)
          continue
        }
        value += ch
      }
    }
    stdin.on('data', onData)
    stdin.once('end', onEnd)
    stdin.once('error', onError)
  })
}

export async function resolveBackupPassphrase(
  env: NodeJS.ProcessEnv,
  confirm: boolean
): Promise<string> {
  const fromEnv = env.OPENPI_BACKUP_PASSPHRASE
  // Erase immediately so passphrases never linger in env or child processes.
  delete env.OPENPI_BACKUP_PASSPHRASE
  if (fromEnv !== undefined) {
    return assertBackupPassphrase(fromEnv)
  }
  const first = await promptHiddenPassphrase('Backup passphrase: ')
  if (first.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    throw new Error(`Passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters.`)
  }
  if (confirm) {
    const second = await promptHiddenPassphrase('Confirm passphrase: ')
    if (first !== second) throw new Error('Passphrases did not match.')
  }
  return first
}

function resolveDataDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  override?: string
): string {
  const trimmed = override?.trim()
  const effectiveEnv = trimmed ? { ...env, OPENPI_DATA_DIR: trimmed } : env
  return resolveHeadlessHostConfig({ env: effectiveEnv, platform }).dataDir
}

export async function runBackupCommand(
  argv: readonly string[],
  options: BackupCliOptions
): Promise<number> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const writeOut = options.stdout ?? ((line: string) => console.log(line))
  const writeErr = options.stderr ?? ((line: string) => console.error(line))

  let destArg: string | undefined
  let dataDirOverride: string | undefined
  let includeKey = false
  let json = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--data-dir') {
      dataDirOverride = takeFlagValue(argv, i, arg)
      i += 1
    } else if (arg === '--include-key') {
      includeKey = true
    } else if (arg === '--json') {
      json = true
    } else if (arg.startsWith('-')) {
      writeErr(`Unknown option for 'openpi backup': ${arg}`)
      return 2
    } else if (!destArg) {
      destArg = arg
    } else {
      writeErr(`Unexpected extra argument: ${arg}`)
      return 2
    }
  }
  if (!destArg) {
    writeErr('Usage: openpi backup <dest-dir> [--data-dir <dir>] [--include-key] [--json]')
    return 2
  }
  const dataDir = resolveDataDir(env, platform, dataDirOverride)
  const passphrase = includeKey ? await resolveBackupPassphrase(env, true) : undefined
  const result = await createBackup({
    dataDir,
    destDir: path.resolve(destArg),
    includeKey,
    passphrase,
    env,
    platform,
    version: options.version,
  })
  if (json) {
    writeOut(JSON.stringify(result))
  } else {
    writeOut(`Backup created: ${result.destDir}`)
    writeOut(
      `Files: ${result.manifest.files.length} (key: ${result.manifest.includes.key ? 'encrypted' : 'excluded'}, keyLocation: ${result.manifest.keyLocation})`
    )
  }
  return 0
}

export async function runRestoreCommand(
  argv: readonly string[],
  options: BackupCliOptions
): Promise<number> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const writeOut = options.stdout ?? ((line: string) => console.log(line))
  const writeErr = options.stderr ?? ((line: string) => console.error(line))

  let backupArg: string | undefined
  let dataDirOverride: string | undefined
  let force = false
  let skipKey = false
  let json = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--data-dir') {
      dataDirOverride = takeFlagValue(argv, i, arg)
      i += 1
    } else if (arg === '--force') {
      force = true
    } else if (arg === '--skip-key') {
      skipKey = true
    } else if (arg === '--json') {
      json = true
    } else if (arg.startsWith('-')) {
      writeErr(`Unknown option for 'openpi restore': ${arg}`)
      return 2
    } else if (!backupArg) {
      backupArg = arg
    } else {
      writeErr(`Unexpected extra argument: ${arg}`)
      return 2
    }
  }
  if (!backupArg) {
    writeErr(
      'Usage: openpi restore <backup-dir> [--data-dir <dir>] [--force] [--skip-key] [--json]'
    )
    return 2
  }
  const backupDir = path.resolve(backupArg)
  const manifest = readAndValidateManifest(backupDir)
  const passphrase =
    manifest.includes.key && !skipKey ? await resolveBackupPassphrase(env, false) : undefined
  const targetDir = resolveDataDir(env, platform, dataDirOverride)
  const result = await restoreBackup({
    backupDir,
    targetDir,
    force,
    skipKey,
    passphrase,
    platform,
    version: options.version,
  })
  if (json) {
    writeOut(JSON.stringify(result))
  } else {
    writeOut(`Backup restored to: ${result.targetDir} (${result.restoredFiles} files)`)
    for (const notice of result.notices) writeOut(`Note: ${notice}`)
  }
  return 0
}
