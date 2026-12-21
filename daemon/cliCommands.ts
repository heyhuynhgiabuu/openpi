import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  executeAuthJsonImport,
  ROTATING_OAUTH_WARNING,
} from '../electron/services/credentials/authImport'
import { SafeStorageCredentialStore } from '../electron/services/credentials/credentialStore'
import { openMainModelsRuntime } from '../electron/session/durableMainLifecycle'
import { unmarkProviderDisconnected } from '../electron/session/durableAuthSync'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { resolveHeadlessHostConfig } from './hostConfig'
import { loadHeadlessCredentialCipher } from './keyFile'
import { acquireDaemonLock } from './lock'
import { validateLocalWorkspacePath } from './workspaceGuard'

const MAX_API_KEY_BYTES = 4096

export interface CliCommandOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly version?: string
  readonly readStdin?: () => Promise<string>
  readonly stdout?: (line: string) => void
  readonly stderr?: (line: string) => void
}

function takeFlagValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`)
  }
  return value
}

function readDataDirFlag(argv: readonly string[]): { dataDir?: string; rest: string[] } {
  let dataDir: string | undefined
  const rest: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--data-dir') {
      dataDir = takeFlagValue(argv, i, arg)
      i += 1
    } else {
      rest.push(arg)
    }
  }
  return { dataDir, rest }
}

function hasControlChars(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

async function readProcessStdin(): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_API_KEY_BYTES + 2) {
      throw new Error(`API key input exceeds ${MAX_API_KEY_BYTES} bytes`)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function withLockedDb<T>(
  options: CliCommandOptions,
  dataDirOverride: string | undefined,
  fn: (ctx: {
    dataDir: string
    agentDir: string
    env: NodeJS.ProcessEnv
    platform: NodeJS.Platform
    unifiedDb: Awaited<ReturnType<typeof openUnifiedDatabase>>
  }) => Promise<T>
): Promise<T> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const effectiveEnv = dataDirOverride ? { ...env, OPENPI_DATA_DIR: dataDirOverride } : env
  const hostConfig = resolveHeadlessHostConfig({
    env: effectiveEnv,
    platform,
    version: options.version ?? '0.11.1',
  })
  const lock = acquireDaemonLock(hostConfig.dataDir, { version: hostConfig.version })
  try {
    const unifiedDb = await openUnifiedDatabase(path.join(hostConfig.dataDir, 'openpi.sqlite'), {
      recoverOnCorrupt: false,
    })
    try {
      return await fn({
        dataDir: hostConfig.dataDir,
        agentDir: hostConfig.agentDir,
        env,
        platform,
        unifiedDb,
      })
    } finally {
      await unifiedDb.close()
    }
  } finally {
    lock.release()
  }
}

export function runKeyInitCommand(
  argv: readonly string[],
  options: CliCommandOptions = {}
): string {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const writeOut = options.stdout ?? ((line: string) => console.log(line))
  let keyFile: string | undefined
  const { dataDir, rest } = readDataDirFlag(argv)
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]
    if (arg === '--key-file') {
      keyFile = takeFlagValue(rest, i, arg)
      i += 1
    } else {
      throw new Error(`Unknown option for key init: ${arg}`)
    }
  }
  const effectiveEnv = dataDir ? { ...env, OPENPI_DATA_DIR: dataDir } : env
  const hostConfig = resolveHeadlessHostConfig({
    env: effectiveEnv,
    platform,
    version: options.version ?? '0.11.1',
  })
  const envKeyFile = env.OPENPI_KEY_FILE?.trim()
  const targetPath = path.resolve(
    keyFile ?? (envKeyFile || path.join(hostConfig.dataDir, 'master.key'))
  )
  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 })
  try {
    fs.lstatSync(targetPath)
    throw new Error(`Refusing to overwrite existing key file or symlink at ${targetPath}`)
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT') throw error
  }
  const fd = fs.openSync(targetPath, 'wx', 0o600)
  let closed = false
  try {
    fs.writeFileSync(fd, `${randomBytes(32).toString('hex')}\n`, 'utf8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    closed = true
    if (platform !== 'win32') fs.chmodSync(targetPath, 0o600)
  } catch (error) {
    if (!closed) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close error on rollback.
      }
    }
    try {
      fs.unlinkSync(targetPath)
    } catch {
      // Avoid leaving a partial keyfile behind.
    }
    throw error
  }
  writeOut(JSON.stringify({ event: 'key_initialized', path: targetPath }))
  return targetPath
}

export async function runWorkspaceAddCommand(
  argv: readonly string[],
  options: CliCommandOptions = {}
): Promise<string> {
  const writeOut = options.stdout ?? ((line: string) => console.log(line))
  const { dataDir, rest } = readDataDirFlag(argv)
  if (rest.length !== 1 || rest[0].startsWith('--')) {
    throw new Error('Usage: openpi-daemon workspace add <path> [--data-dir <path>]')
  }
  const canonical = await withLockedDb(options, dataDir, async (ctx) => {
    const validated = validateLocalWorkspacePath(rest[0], ctx.dataDir)
    const sessionIndex = await SessionIndexStore.open(ctx.unifiedDb.db)
    return sessionIndex.upsertWorkspace(validated)
  })
  writeOut(JSON.stringify({ event: 'workspace_added', path: canonical }))
  return canonical
}

function requireConfiguredCipher(env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  const loaded = loadHeadlessCredentialCipher({ env, platform })
  if (loaded.source === 'unavailable') {
    throw new Error(
      'No master key configured; run `openpi-daemon key init` and set OPENPI_KEY_FILE=<path>'
    )
  }
  return loaded
}

export async function runAuthCommand(
  subcommand: string | undefined,
  argv: readonly string[],
  options: CliCommandOptions = {}
): Promise<void> {
  const writeOut = options.stdout ?? ((line: string) => console.log(line))
  const writeErr = options.stderr ?? ((line: string) => console.error(line))
  const { dataDir, rest } = readDataDirFlag(argv)

  if (subcommand === 'list') {
    if (rest.length > 0) throw new Error('Usage: openpi-daemon auth list [--data-dir <path>]')
    await withLockedDb(options, dataDir, async (ctx) => {
      const loaded = loadHeadlessCredentialCipher({ env: ctx.env, platform: ctx.platform })
      const credentials = await SafeStorageCredentialStore.open(ctx.unifiedDb.db, loaded.cipher)
      const runtime = await openMainModelsRuntime({
        unifiedDb: ctx.unifiedDb,
        credentials,
        getAgentDir: () => ctx.agentDir,
        log: () => undefined,
      })
      const providers = (await runtime.getProviderStatuses()).map((s) => {
        const entry: {
          id: string
          displayName: string
          configured: boolean
          modelCount: number
          source?: string
        } = {
          id: s.id,
          displayName: s.displayName,
          configured: s.configured,
          modelCount: s.modelCount,
        }
        if (s.source) entry.source = s.source
        return entry
      })
      writeOut(JSON.stringify({ event: 'auth_providers', cipherSource: loaded.source, providers }))
    })
    return
  }

  if (subcommand === 'set-key') {
    if (rest.length !== 1 || rest[0].startsWith('--')) {
      throw new Error(
        'Usage: openpi-daemon auth set-key <provider> [--data-dir <path>] (reads key from stdin only)'
      )
    }
    const provider = rest[0].trim()
    if (!provider || hasControlChars(provider)) throw new Error('Invalid provider id')
    const rawKey = (await (options.readStdin ?? readProcessStdin)()).replace(/\r?\n$/, '')
    if (!rawKey || !rawKey.trim() || hasControlChars(rawKey)) {
      throw new Error('API key on stdin must be non-empty without control characters')
    }
    if (Buffer.byteLength(rawKey, 'utf8') > MAX_API_KEY_BYTES) {
      throw new Error(`API key exceeds ${MAX_API_KEY_BYTES} bytes`)
    }
    await withLockedDb(options, dataDir, async (ctx) => {
      const loaded = requireConfiguredCipher(ctx.env, ctx.platform)
      const sessionIndex = await SessionIndexStore.open(ctx.unifiedDb.db)
      const credentials = await SafeStorageCredentialStore.open(ctx.unifiedDb.db, loaded.cipher)
      await credentials.modify(provider, async () => ({ type: 'api_key', key: rawKey.trim() }))
      await unmarkProviderDisconnected(sessionIndex, provider)
    })
    writeOut(JSON.stringify({ event: 'auth_key_saved', provider }))
    return
  }

  if (subcommand === 'import') {
    let overwrite = false
    for (const arg of rest) {
      if (arg === '--overwrite') overwrite = true
      else throw new Error(`Unknown option for auth import: ${arg}`)
    }
    await withLockedDb(options, dataDir, async (ctx) => {
      const loaded = requireConfiguredCipher(ctx.env, ctx.platform)
      const sessionIndex = await SessionIndexStore.open(ctx.unifiedDb.db)
      const credentials = await SafeStorageCredentialStore.open(ctx.unifiedDb.db, loaded.cipher)
      const result = await executeAuthJsonImport({
        authPath: path.join(ctx.agentDir, 'auth.json'),
        store: credentials,
        overwrite,
      })
      for (const providerId of result.imported) {
        await unmarkProviderDisconnected(sessionIndex, providerId)
      }
      if (result.warnings.includes(ROTATING_OAUTH_WARNING)) writeErr(ROTATING_OAUTH_WARNING)
      writeOut(JSON.stringify({ event: 'auth_imported', ...result }))
    })
    return
  }

  throw new Error('Usage: openpi-daemon auth <set-key|import|list> [options]')
}
