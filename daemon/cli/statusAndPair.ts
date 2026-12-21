import { spawn } from 'node:child_process'
import { readDataDirAndJsonFlags } from '../cliFlags'
import { sendControlRequest, waitForDaemonExit } from '../controlClient'
import { controlPairResultSchema, controlStatusResultSchema } from '../controlProtocol'
import { inspectDaemonLock } from '../lock'
import { errorCodeOf } from '../lockGuard'
import { encodeQrMatrix, renderQrTerminal } from './qrTerminal'
import {
  resolveCliDataDir,
  resolveLiveControlSocket,
  type CliRuntimeOptions,
} from './resourceCommands'

export function parseHttpsOrigin(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || !/^https:\/\//i.test(trimmed) || /[\\?#]/.test(trimmed)) return null
  for (const ch of trimmed) {
    const code = ch.codePointAt(0) ?? 0
    if (code <= 0x1f || code === 0x7f || code === 0x40) return null
  }
  const slash = trimmed.indexOf('/', 'https://'.length)
  if (slash !== -1 && slash !== trimmed.length - 1) return null
  try {
    const parsed = new URL(trimmed)
    if (
      parsed.protocol !== 'https:' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.port === '0' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return null
    }
    return parsed.origin
  } catch {
    return null
  }
}

function openBareUrl(url: string, platform: NodeJS.Platform): void {
  const cmd = platform === 'darwin' ? 'open' : platform === 'linux' ? 'xdg-open' : null
  if (!cmd) return
  try {
    const child = spawn(cmd, [url], { detached: true, stdio: 'ignore' })
    child.on('error', () => undefined)
    child.unref()
  } catch {
    // Headless or missing opener: URL is already printed on stdout.
  }
}

export async function runStatusCommand(
  argv: readonly string[],
  opts: CliRuntimeOptions = {}
): Promise<number> {
  const writeOut = opts.stdout ?? ((line: string) => console.log(line))
  const { dataDir: override, json, rest } = readDataDirAndJsonFlags(argv)
  if (rest.length > 0) throw new Error('Usage: openpi status [--data-dir <path>] [--json]')
  const dataDir = resolveCliDataDir(opts, override)
  const lock = inspectDaemonLock(dataDir)
  if (lock.status !== 'live') {
    const payload = { state: 'stopped' as const, dataDir }
    writeOut(json ? JSON.stringify(payload) : `stopped (${dataDir})`)
    return 0
  }
  const controlSocketPath = resolveLiveControlSocket(dataDir, lock.info.controlSocketPath, opts)
  const platform = opts.platform ?? process.platform
  if (platform === 'win32' || !controlSocketPath) {
    const payload = {
      state: lock.info.state ?? 'running',
      pid: lock.info.pid,
      version: lock.info.version,
      startedAt: lock.info.startedAt,
      dataDir,
      controlSocket: 'unavailable',
    }
    writeOut(
      json
        ? JSON.stringify(payload)
        : `${payload.state} (pid ${payload.pid}, v${payload.version}, control socket unavailable)`
    )
    return 0
  }
  const res = await sendControlRequest(
    controlSocketPath,
    { op: 'status' },
    { timeoutMs: 1_500, platform }
  )
  if (res.kind === 'ok') {
    const parsed = controlStatusResultSchema.parse(res.result)
    if (json) {
      writeOut(JSON.stringify(parsed))
      return 0
    }
    writeOut(
      [
        `State:       ${parsed.state}`,
        `PID:         ${parsed.pid}`,
        `Version:     ${parsed.version}`,
        `Endpoint:    ${parsed.endpoint}`,
        `UI:          ${parsed.ui}`,
        `Control:     ${parsed.controlEnabled ? 'enabled' : 'disabled'}`,
        `Cipher:      ${parsed.cipherSource}`,
        `Workspaces:  ${parsed.workspaceCount}`,
        `Devices:     ${parsed.activeDeviceCount} active`,
        `Data dir:    ${parsed.dataDir}`,
        `Started at:  ${parsed.startedAt}`,
      ].join('\n')
    )
    return 0
  }
  const fallbackState =
    lock.info.state === 'starting' || lock.info.state === 'stopping'
      ? lock.info.state
      : 'not_answering'
  const payload: {
    state: 'starting' | 'stopping' | 'not_answering'
    pid: number
    version: string
    dataDir: string
    reason?: string
  } = {
    state: fallbackState,
    pid: lock.info.pid,
    version: lock.info.version,
    dataDir,
  }
  if (res.kind === 'unavailable' && res.reason) payload.reason = res.reason
  writeOut(
    json
      ? JSON.stringify(payload)
      : `${fallbackState} (pid ${lock.info.pid}, ${dataDir})${res.kind === 'unavailable' && res.reason ? `: ${res.reason}` : ''}`
  )
  return 0
}

export async function runStopCommand(
  argv: readonly string[],
  opts: CliRuntimeOptions = {}
): Promise<void> {
  const writeOut = opts.stdout ?? ((line: string) => console.log(line))
  let waitSeconds = 10
  const filtered: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--wait') {
      const next = argv[i + 1]
      if (!next || !/^\d+(?:\.\d+)?$/.test(next) || Number(next) < 1) {
        throw new Error('Invalid --wait value (expected seconds >= 1)')
      }
      waitSeconds = Number(next)
      i += 1
    } else {
      filtered.push(arg)
    }
  }
  const { dataDir: override, json, rest } = readDataDirAndJsonFlags(filtered)
  if (json || rest.length > 0) {
    throw new Error('Usage: openpi stop [--wait <s>] [--data-dir <path>]')
  }
  const dataDir = resolveCliDataDir(opts, override)
  const lock = inspectDaemonLock(dataDir)
  if (lock.status !== 'live') {
    writeOut(`OpenPi daemon is not running (${dataDir}).`)
    return
  }
  const pid = lock.info.pid
  const platform = opts.platform ?? process.platform
  const controlSocketPath = resolveLiveControlSocket(dataDir, lock.info.controlSocketPath, opts)
  let sent = false
  if (platform !== 'win32' && controlSocketPath) {
    const res = await sendControlRequest(
      controlSocketPath,
      { op: 'stop' },
      { timeoutMs: 2_000, platform }
    )
    if (res.kind === 'ok') sent = true
  }
  if (!sent) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch (error) {
      if (errorCodeOf(error) !== 'ESRCH') throw error
    }
  }
  const exited = await waitForDaemonExit(dataDir, pid, waitSeconds * 1_000)
  if (!exited) {
    throw new Error(
      `Timed out after ${waitSeconds}s waiting for OpenPi daemon (PID ${pid}) to stop`
    )
  }
  writeOut(JSON.stringify({ event: 'stopped', pid, dataDir }))
}

export async function runPairCommand(
  argv: readonly string[],
  opts: CliRuntimeOptions = {}
): Promise<void> {
  const writeOut = opts.stdout ?? ((line: string) => console.log(line))
  const env = opts.env ?? process.env
  const platform = opts.platform ?? process.platform
  let showQr = false
  let openBrowser = false
  let explicitUrlRaw: string | undefined
  const filtered: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--qr') showQr = true
    else if (arg === '--open') openBrowser = true
    else if (arg === '--url') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) throw new Error('Missing https:// origin after --url')
      explicitUrlRaw = next
      i += 1
    } else {
      filtered.push(arg)
    }
  }
  const { dataDir: override, json, rest } = readDataDirAndJsonFlags(filtered)
  if (rest.length > 0) {
    throw new Error(
      'Usage: openpi pair [--qr] [--open] [--url <https-origin>] [--data-dir <path>] [--json]'
    )
  }
  // Validate --url before contacting the daemon so invalid origins never mint a pairing code.
  const explicitUrl = explicitUrlRaw !== undefined ? parseHttpsOrigin(explicitUrlRaw) : null
  if (explicitUrlRaw !== undefined && !explicitUrl) {
    throw new Error(
      `Invalid --url "${explicitUrlRaw}". Expected a bare https:// origin without path, query, or fragment.`
    )
  }
  // Pre-validate QR capacity so an oversized --url never burns a single-use pairing code.
  if (showQr && explicitUrl) {
    encodeQrMatrix(explicitUrl)
  }
  const dataDir = resolveCliDataDir(opts, override)
  const lock = inspectDaemonLock(dataDir)
  if (lock.status !== 'live') {
    throw new Error(
      `OpenPi daemon is not running (${dataDir}). Start it first with \`openpi daemon\`.`
    )
  }
  const controlSocketPath = resolveLiveControlSocket(dataDir, lock.info.controlSocketPath, opts)
  if (platform === 'win32' || !controlSocketPath) {
    throw new Error(
      'Runtime pairing via control socket is not available on this platform. Restart with --print-pair-code.'
    )
  }
  const res = await sendControlRequest(controlSocketPath, { op: 'pair' }, { platform })
  if (res.kind !== 'ok') {
    const detail =
      res.kind === 'error'
        ? res.error
        : res.kind === 'timeout'
          ? 'timed out'
          : (res.reason ?? 'unreachable')
    throw new Error(`Failed to mint pairing code: ${detail}`)
  }
  const pair = controlPairResultSchema.parse(res.result)
  const httpsAllowed = pair.allowedOrigins.find((origin) => origin.startsWith('https://'))
  const httpEndpoint =
    pair.endpoint.startsWith('https://') || pair.endpoint.startsWith('http://')
      ? pair.endpoint
      : null
  const url = explicitUrl ?? httpsAllowed ?? httpEndpoint
  if (json) {
    const out: { code: string; expiresAt: number; url?: string } = {
      code: pair.code,
      expiresAt: pair.expiresAt,
    }
    if (url) out.url = url
    writeOut(JSON.stringify(out))
    return
  }
  if (url) writeOut(`Open: ${url}`)
  writeOut(
    `Pairing code (single-use, expires ${new Date(pair.expiresAt).toLocaleTimeString()}): ${pair.code}`
  )
  if (showQr && url) {
    writeOut('')
    writeOut(renderQrTerminal(encodeQrMatrix(url)))
  }
  if (openBrowser && url && !env.CI) openBareUrl(url, platform)
}
