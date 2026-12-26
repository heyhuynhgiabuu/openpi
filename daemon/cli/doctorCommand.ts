import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'

const nodeRequire = createRequire(import.meta.url)
// Node 22.19 omits experimental node:sqlite from module.builtinModules; load via createRequire so Vite 8 does not reject it.
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: typeof NodeDatabaseSync
}
import { readDataDirAndJsonFlags } from '../cliFlags'
import { sendControlRequest } from '../controlClient'
import { readDaemonConfig, type DaemonConfig } from '../daemonConfig'
import { readMasterKeyEnvMeta } from '../envVars'
import { parseMasterKeyMaterial, readMasterKeyFile } from '../keyFile'
import { errorCodeOf } from '../lockGuard'
import { inspectDaemonLock } from '../lock'
import os from 'node:os'
import {
  checkAllowedOrigins,
  checkCfAccessConfig,
  checkCloudflared,
  checkDevPreviewConfig,
  checkGondolin,
  checkLegacyDataDirs,
  checkLegacyService,
} from './doctorChecks'
import {
  buildOpenPiPaths,
  resolveConfiguredKeySource,
  type PathsCommandOptions,
} from './pathsCommand'

export interface DoctorCheck {
  readonly name: string
  readonly status: 'ok' | 'warn' | 'fail'
  readonly detail: string
}

export interface DoctorCommandOptions extends PathsCommandOptions {
  readonly nodeVersion?: string
}

function checkNodeVersion(raw: string): DoctorCheck {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(raw.trim())
  if (!m) return { name: 'node', status: 'fail', detail: `Unrecognized Node version: ${raw}` }
  const maj = Number(m[1])
  const min = Number(m[2])
  const supported = (maj === 22 && min >= 19) || maj === 23 || maj === 24
  if (supported) return { name: 'node', status: 'ok', detail: raw }
  if (maj >= 25) {
    return {
      name: 'node',
      status: 'warn',
      detail: `${raw} is outside tested range (>=22.19.0 <25)`,
    }
  }
  return { name: 'node', status: 'fail', detail: `${raw} (requires Node >=22.19.0 <25)` }
}

function checkKeyFile(filePath: string, source: string, platform: NodeJS.Platform): DoctorCheck {
  try {
    // Validates non-symlink, regular file, dev/ino, size, POSIX 0600, and exact 32-byte material.
    const key = readMasterKeyFile(filePath, { platform })
    key.fill(0)
    return { name: 'master_key', status: 'ok', detail: `${source} (${filePath})` }
  } catch (err) {
    return {
      name: 'master_key',
      status: 'fail',
      detail: `${source} (${filePath}): ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

function findExecutable(candidates: readonly string[]): string | null {
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // Keep checking remaining candidates.
    }
  }
  return null
}

function checkSqliteReadOnly(sqliteDb: string, lockLivePid: number | null): DoctorCheck {
  if (!fs.existsSync(sqliteDb)) {
    return { name: 'sqlite_db', status: 'warn', detail: `Not initialized yet: ${sqliteDb}` }
  }
  const size = fs.statSync(sqliteDb).size
  if (lockLivePid !== null) {
    return {
      name: 'sqlite_db',
      status: 'ok',
      detail: `Present (${size} bytes; offline quick_check skipped while daemon PID ${lockLivePid} runs)`,
    }
  }
  try {
    const db = new DatabaseSync(sqliteDb, { readOnly: true })
    try {
      const row = db.prepare('PRAGMA quick_check(1)').get()
      const checkVal = row && typeof row === 'object' ? Object.values(row)[0] : undefined
      return checkVal === 'ok'
        ? { name: 'sqlite_db', status: 'ok', detail: `quick_check ok (${size} bytes)` }
        : { name: 'sqlite_db', status: 'fail', detail: `quick_check returned ${String(checkVal)}` }
    } finally {
      db.close()
    }
  } catch (err) {
    return {
      name: 'sqlite_db',
      status: 'fail',
      detail: `Read-only check failed: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

export async function runDoctorCommand(
  argv: readonly string[],
  opts: DoctorCommandOptions
): Promise<number> {
  const writeOut = opts.stdout ?? ((line: string) => console.log(line))
  const env = opts.env ?? process.env
  const platform = opts.platform ?? process.platform
  const { dataDir: override, json, rest } = readDataDirAndJsonFlags(argv)
  if (rest.length > 0) throw new Error('Usage: coca doctor [--data-dir <path>] [--json]')
  const paths = buildOpenPiPaths(opts.repoRoot, opts, override)
  const checks: DoctorCheck[] = [checkNodeVersion(opts.nodeVersion ?? process.version)]

  const missingBuilds = [
    ['out/cli/index.js', paths.cliBundle],
    ['out/daemon/index.js', paths.daemonBundle],
    ['out/renderer/index.html', path.join(paths.rendererDir, 'index.html')],
  ].filter(([, file]) => !fs.existsSync(file))
  checks.push(
    missingBuilds.length === 0
      ? { name: 'build', status: 'ok', detail: 'CLI, daemon, and renderer bundles ready' }
      : {
          name: 'build',
          status: 'fail',
          detail: `Missing: ${missingBuilds.map(([l]) => l).join(', ')} (run \`npm run build\`)`,
        }
  )

  let dataDirStat: fs.Stats | null = null
  try {
    dataDirStat = fs.lstatSync(paths.dataDir)
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') {
      checks.push({
        name: 'data_dir',
        status: 'fail',
        detail: err instanceof Error ? err.message : String(err),
      })
    }
  }
  if (!dataDirStat) {
    if (!checks.some((c) => c.name === 'data_dir')) {
      checks.push({ name: 'data_dir', status: 'warn', detail: `Not created yet: ${paths.dataDir}` })
    }
  } else {
    const uid = process.getuid?.()
    if (dataDirStat.isSymbolicLink() || !dataDirStat.isDirectory()) {
      checks.push({
        name: 'data_dir',
        status: 'fail',
        detail: `Not a regular directory: ${paths.dataDir}`,
      })
    } else if (
      platform !== 'win32' &&
      ((uid !== undefined && dataDirStat.uid !== uid) || (dataDirStat.mode & 0o022) !== 0)
    ) {
      checks.push({
        name: 'data_dir',
        status: 'fail',
        detail: `Unsafe owner or group/world-writable permissions on ${paths.dataDir} (run chmod 700)`,
      })
    } else {
      checks.push({ name: 'data_dir', status: 'ok', detail: paths.dataDir })
    }
  }

  let parsedConfig: DaemonConfig | null = null
  try {
    parsedConfig = readDaemonConfig(paths.dataDir, { platform })
    checks.push({
      name: 'daemon_config',
      status: 'ok',
      detail: parsedConfig ? paths.daemonConfig : 'absent (defaults)',
    })
  } catch (err) {
    checks.push({
      name: 'daemon_config',
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
    })
  }

  const keySource = resolveConfiguredKeySource(env, parsedConfig)
  if (keySource.kind === 'file') {
    checks.push(checkKeyFile(keySource.filePath, keySource.source, platform))
  } else if (keySource.kind === 'env') {
    const meta = readMasterKeyEnvMeta(env)
    try {
      const key = parseMasterKeyMaterial(meta?.value ?? '')
      key.fill(0)
      checks.push({ name: 'master_key', status: 'ok', detail: `${keySource.source} (env)` })
    } catch (err) {
      checks.push({
        name: 'master_key',
        status: 'fail',
        detail: `${keySource.source}: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  } else {
    checks.push({
      name: 'master_key',
      status: 'warn',
      detail: 'Not configured (encrypted credential stores remain locked)',
    })
  }

  const lock = inspectDaemonLock(paths.dataDir)
  checks.push(checkSqliteReadOnly(paths.sqliteDb, lock.status === 'live' ? lock.info.pid : null))

  if (platform === 'darwin') {
    const bin = findExecutable(['/usr/bin/sandbox-exec'])
    checks.push(
      bin
        ? { name: 'sandbox', status: 'ok', detail: `macOS Seatbelt (${bin})` }
        : { name: 'sandbox', status: 'warn', detail: 'sandbox-exec not found' }
    )
  } else if (platform === 'linux') {
    const bin = findExecutable(['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'])
    checks.push(
      bin
        ? { name: 'sandbox', status: 'ok', detail: `Linux bubblewrap (${bin})` }
        : { name: 'sandbox', status: 'warn', detail: 'bubblewrap (bwrap) not found' }
    )
  } else {
    checks.push({ name: 'sandbox', status: 'warn', detail: `No OS sandbox on ${platform}` })
  }

  if (lock.status !== 'live') {
    checks.push({ name: 'daemon', status: 'ok', detail: 'stopped' })
  } else if (platform !== 'win32' && (lock.info.controlSocketPath || paths.controlSocket)) {
    const sock = lock.info.controlSocketPath ?? paths.controlSocket
    const res = sock
      ? await sendControlRequest(sock, { op: 'status' }, { timeoutMs: 1_500, platform })
      : null
    checks.push(
      res?.kind === 'ok'
        ? {
            name: 'daemon',
            status: 'ok',
            detail: `running (pid ${lock.info.pid}, control socket ok)`,
          }
        : {
            name: 'daemon',
            status: 'warn',
            detail: `lock live (pid ${lock.info.pid}, control socket ${res?.kind ?? 'absent'})`,
          }
    )
  } else {
    checks.push({ name: 'daemon', status: 'ok', detail: `running (pid ${lock.info.pid})` })
  }

  if (paths.serviceFile) {
    checks.push({
      name: 'service',
      status: 'ok',
      detail: fs.existsSync(paths.serviceFile)
        ? `installed (${paths.serviceFile})`
        : 'not installed',
    })
  }
  const homeDir = opts.homeDir ?? (env.HOME || env.USERPROFILE || os.homedir())
  for (const extra of [
    checkLegacyService(platform, homeDir),
    checkLegacyDataDirs(paths.dataDir, { env, platform, homeDir }),
  ]) {
    if (extra) checks.push(extra)
  }
  checks.push(
    checkCloudflared(env, platform),
    checkAllowedOrigins(parsedConfig),
    checkCfAccessConfig(parsedConfig),
    checkDevPreviewConfig(parsedConfig),
    checkGondolin({ repoRoot: opts.repoRoot, platform, arch: process.arch, homeDir, env })
  )
  const failed = checks.some((c) => c.status === 'fail')
  if (json) writeOut(JSON.stringify({ ok: !failed, checks }))
  else
    for (const c of checks) writeOut(`[${c.status.toUpperCase()}] ${c.name.padEnd(14)} ${c.detail}`)
  return failed ? 1 : 0
}
