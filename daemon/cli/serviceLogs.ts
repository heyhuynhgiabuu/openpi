import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { readDataDirFlag } from '../cliFlags'
import { errorCodeOf } from '../lockGuard'
import { serviceLogPath } from './serviceFiles'
import { resolveEffectiveServiceDataDir } from './servicePreflight'

export type ParsedLogsArgs =
  | { readonly ok: true; readonly follow: boolean; readonly lines: number }
  | { readonly ok: false; readonly error: string }

export interface LogsCommandOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly homeDir?: string
  readonly stdout?: (line: string) => void
  readonly stderr?: (line: string) => void
  readonly tailFn?: (logPath: string, lines: number) => number
}

function parseLineCount(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) && n >= 1 && n <= 10_000 ? n : null
}

export function parseServiceLogsArgs(args: readonly string[]): ParsedLogsArgs {
  let follow = false
  let lines = 100
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (arg === '-f' || arg === '--follow') {
      follow = true
      continue
    }
    if (arg === '-n' || arg === '--lines') {
      const next = args[i + 1]
      if (next === undefined) return { ok: false, error: `Missing value for ${arg}.` }
      const parsed = parseLineCount(next)
      if (parsed === null) {
        return { ok: false, error: `Invalid line count: ${next} (expected 1..10000).` }
      }
      lines = parsed
      i += 1
      continue
    }
    if (arg.startsWith('-n=') || arg.startsWith('--lines=')) {
      const raw = arg.slice(arg.indexOf('=') + 1)
      const parsed = parseLineCount(raw)
      if (parsed === null) {
        return { ok: false, error: `Invalid line count: ${raw} (expected 1..10000).` }
      }
      lines = parsed
      continue
    }
    return { ok: false, error: `Unknown option for 'openpi logs': ${arg}` }
  }
  return { ok: true, follow, lines }
}

export function readLastLogLines(logPath: string, maxLines: number, maxBytes = 512 * 1024): string {
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const fd = fs.openSync(logPath, flags)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) throw new Error(`Refusing to read non-regular log file: ${logPath}`)
    if (stat.size === 0 || maxLines <= 0) return ''
    const toRead = Math.min(stat.size, Math.max(1, maxBytes))
    const start = stat.size - toRead
    const buf = Buffer.allocUnsafe(toRead)
    let offset = 0
    while (offset < toRead) {
      const read = fs.readSync(fd, buf, offset, toRead - offset, start + offset)
      if (read <= 0) break
      offset += read
    }
    let text = buf.subarray(0, offset).toString('utf8')
    if (start > 0) {
      const firstNl = text.indexOf('\n')
      text = firstNl >= 0 ? text.slice(firstNl + 1) : ''
    }
    const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text
    if (!trimmed) return ''
    return `${trimmed.split('\n').slice(-maxLines).join('\n')}\n`
  } finally {
    fs.closeSync(fd)
  }
}

function defaultTail(logPath: string, lines: number): number {
  const res = spawnSync('tail', ['-n', String(lines), '-f', '--', logPath], { stdio: 'inherit' })
  if (res.signal === 'SIGINT' || res.signal === 'SIGTERM') return 0
  return res.status ?? 1
}

export function runLogsCommand(argv: readonly string[], options: LogsCommandOptions = {}): number {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const writeOut = options.stdout ?? ((line: string) => process.stdout.write(line))
  const writeErr = options.stderr ?? ((line: string) => console.error(line))
  const { dataDir: override, rest } = readDataDirFlag(argv)
  const parsed = parseServiceLogsArgs(rest)
  if (!parsed.ok) {
    writeErr(parsed.error)
    return 2
  }
  const dataDir = resolveEffectiveServiceDataDir({
    env,
    platform,
    homeDir: options.homeDir,
    override,
  })
  const logPath = serviceLogPath(dataDir)
  let logStat: fs.Stats
  try {
    logStat = fs.lstatSync(logPath)
  } catch (err) {
    if (errorCodeOf(err) === 'ENOENT') {
      writeErr(
        `No daemon log found at ${logPath}. Install and start with 'openpi service install'.`
      )
      return 1
    }
    throw err
  }
  if (logStat.isSymbolicLink() || !logStat.isFile()) {
    writeErr(`Refusing to read non-regular or symlink log file: ${logPath}`)
    return 1
  }
  if (parsed.follow) return (options.tailFn ?? defaultTail)(logPath, parsed.lines)
  writeOut(readLastLogLines(logPath, parsed.lines))
  return 0
}
