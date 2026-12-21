import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { formatUrlHost } from '../bind'
import { resolveHeadlessHostConfig } from '../hostConfig'
import { localAttachTokenPath } from '../localAttach'
import { inspectDaemonLock } from '../lock'
import { errorCodeOf } from '../lockGuard'

export interface ResolvedElectronBinary {
  readonly executable: string
  readonly isDevElectron: boolean
}

export interface AttachCommandOptions {
  readonly repoRoot: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly stdout?: (line: string) => void
  readonly spawnFn?: typeof spawn
}

export function resolveElectronBinary(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): ResolvedElectronBinary {
  const override = env.OPENPI_ELECTRON_PATH?.trim()
  if (override) {
    if (!fs.existsSync(override)) {
      throw new Error(`OPENPI_ELECTRON_PATH does not exist: ${override}`)
    }
    return { executable: override, isDevElectron: false }
  }
  const electronPkgDir = path.join(repoRoot, 'node_modules', 'electron')
  const pathTxt = path.join(electronPkgDir, 'path.txt')
  if (fs.existsSync(pathTxt)) {
    const relExec = fs.readFileSync(pathTxt, 'utf8').trim()
    const candidate = path.join(electronPkgDir, 'dist', relExec)
    if (relExec && fs.existsSync(candidate)) {
      return { executable: candidate, isDevElectron: true }
    }
  }
  if (platform === 'darwin') {
    const appBinary = '/Applications/OpenPi.app/Contents/MacOS/OpenPi'
    if (fs.existsSync(appBinary)) {
      return { executable: appBinary, isDevElectron: false }
    }
  }
  throw new Error(
    'Could not find an Electron binary. Run `npm install` in this checkout, install OpenPi.app, or set OPENPI_ELECTRON_PATH.'
  )
}

function normalizeClientHost(host: string): string {
  const trimmed = host.trim()
  if (trimmed === '0.0.0.0') return '127.0.0.1'
  if (trimmed === '::' || trimmed === '[::]') return '[::1]'
  return formatUrlHost(trimmed)
}

function inferAttachTarget(dataDir: string): string {
  const lock = inspectDaemonLock(dataDir)
  if (lock.status !== 'live') {
    throw new Error(
      `No running OpenPi daemon found for ${dataDir}. Pass an explicit target URL or start the daemon first.`
    )
  }
  if (lock.info.socketPath) return `unix://${lock.info.socketPath}`
  if (lock.info.port && lock.info.port > 0) {
    const host = normalizeClientHost(lock.info.host ?? '127.0.0.1')
    return `http://${host}:${lock.info.port}`
  }
  throw new Error(
    `Running daemon PID ${lock.info.pid} does not expose an attachable socket or port.`
  )
}

export async function runAttachCommand(
  argv: readonly string[],
  options: AttachCommandOptions
): Promise<void> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const writeOut = options.stdout ?? ((line: string) => console.log(line))
  let dataDirOverride: string | undefined
  let tokenFile: string | undefined
  const positionals: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--data-dir') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) throw new Error('Missing value for --data-dir')
      dataDirOverride = next
      i += 1
    } else if (arg === '--token-file') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) throw new Error('Missing value for --token-file')
      tokenFile = next
      i += 1
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option for openpi attach: ${arg}`)
    } else {
      positionals.push(arg)
    }
  }
  if (positionals.length > 1) {
    throw new Error(
      'Usage: openpi attach [<url|unix://path>] [--data-dir <path>] [--token-file <path>]'
    )
  }
  const effectiveEnv = dataDirOverride ? { ...env, OPENPI_DATA_DIR: dataDirOverride } : env
  const hostConfig = resolveHeadlessHostConfig({ env: effectiveEnv, platform })
  const inferred = positionals[0] === undefined
  const target = positionals[0] ?? inferAttachTarget(hostConfig.dataDir)
  let resolvedTokenFile = tokenFile ? path.resolve(tokenFile) : undefined
  if (!resolvedTokenFile && inferred && target.startsWith('unix://')) {
    const candidate = localAttachTokenPath(hostConfig.dataDir)
    try {
      const st = fs.lstatSync(candidate)
      if (!st.isSymbolicLink() && st.isFile()) resolvedTokenFile = candidate
    } catch (err) {
      if (errorCodeOf(err) !== 'ENOENT') throw err
    }
  }
  const resolved = resolveElectronBinary(options.repoRoot, env, platform)
  const args = [
    ...(resolved.isDevElectron ? [options.repoRoot] : []),
    '--attach',
    target,
    ...(resolvedTokenFile ? ['--attach-token-file', resolvedTokenFile] : []),
  ]
  if (target.startsWith('http://') || target.startsWith('https://')) {
    writeOut('Note: HTTP/HTTPS attach prompts for a pairing code in the window (`openpi pair`).')
  }
  const spawnFn = options.spawnFn ?? spawn
  await new Promise<void>((resolve, reject) => {
    const child = spawnFn(resolved.executable, args, {
      detached: true,
      stdio: 'ignore',
      env,
    })
    const onError = (err: Error): void => {
      reject(new Error(`Failed to launch Electron (${resolved.executable}): ${err.message}`))
    }
    child.once('error', onError)
    child.once('spawn', () => {
      child.off('error', onError)
      child.on('error', () => undefined)
      child.unref()
      writeOut(
        JSON.stringify({ event: 'attach_launched', target, executable: resolved.executable })
      )
      resolve()
    })
  })
}

export function runMigrateKeyCommand(
  argv: readonly string[],
  options: AttachCommandOptions
): Promise<number> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  let dataDirOverride: string | undefined
  const positionals: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--data-dir') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) throw new Error('Missing value for --data-dir')
      dataDirOverride = next
      i += 1
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option for openpi migrate-key: ${arg}`)
    } else {
      positionals.push(arg)
    }
  }
  if (positionals.length !== 1) {
    throw new Error('Usage: openpi migrate-key <key-file> [--data-dir <path>]')
  }
  const absKeyFile = path.resolve(positionals[0])
  if (!fs.existsSync(absKeyFile)) {
    throw new Error(
      `Master key file does not exist: ${absKeyFile}. Create it with \`openpi key init\`.`
    )
  }
  const effectiveEnv = dataDirOverride ? { ...env, OPENPI_DATA_DIR: dataDirOverride } : env
  const hostConfig = resolveHeadlessHostConfig({ env: effectiveEnv, platform })
  const lock = inspectDaemonLock(hostConfig.dataDir)
  if (lock.status === 'live') {
    throw new Error(
      `Cannot migrate credentials while daemon PID ${lock.info.pid} holds ${hostConfig.dataDir}. Stop it first.`
    )
  }
  const resolved = resolveElectronBinary(options.repoRoot, env, platform)
  const explicitDataDir = dataDirOverride?.trim() || env.OPENPI_DATA_DIR?.trim() || undefined
  const args = [
    ...(resolved.isDevElectron ? [options.repoRoot] : []),
    '--migrate-credentials-to-key-file',
    absKeyFile,
    ...(explicitDataDir ? [`--user-data-dir=${path.resolve(explicitDataDir)}`] : []),
  ]
  const spawnFn = options.spawnFn ?? spawn
  return new Promise<number>((resolve, reject) => {
    const child = spawnFn(resolved.executable, args, { stdio: 'inherit', env })
    child.once('error', reject)
    child.once('exit', (code) => resolve(code ?? 1))
  })
}
