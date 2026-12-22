import path from 'node:path'
import { readDataDirAndJsonFlags } from '../cliFlags'
import { sendControlRequest } from '../controlClient'
import { controlDeviceItemSchema, controlWorkspaceItemSchema } from '../controlProtocol'
import { resolveControlSocketPath } from '../controlSocket'
import { inspectDaemonLock } from '../lock'
import type { DaemonEntryLoader } from './loadDaemonEntry'
import { resolveEffectiveServiceDataDir } from './serviceDataDir'

export interface CliRuntimeOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly homeDir?: string
  readonly version?: string
  readonly stdout?: (line: string) => void
  readonly stderr?: (line: string) => void
  readonly loadDaemon?: DaemonEntryLoader
}

export function resolveCliDataDir(opts: CliRuntimeOptions, override?: string): string {
  return resolveEffectiveServiceDataDir({
    env: opts.env ?? process.env,
    platform: opts.platform ?? process.platform,
    homeDir: opts.homeDir,
    override,
  })
}

export function resolveLiveControlSocket(
  dataDir: string,
  lockSocketPath: string | undefined,
  opts: CliRuntimeOptions
): string | null {
  if (lockSocketPath) return lockSocketPath
  try {
    return resolveControlSocketPath(dataDir, {
      env: opts.env,
      platform: opts.platform,
      createDir: false,
    })
  } catch {
    return null
  }
}

export async function runDevicesCommand(
  sub: string | undefined,
  argv: readonly string[],
  opts: CliRuntimeOptions = {}
): Promise<void> {
  const writeOut = opts.stdout ?? ((line: string) => console.log(line))
  const { dataDir: override, json, rest } = readDataDirAndJsonFlags(argv)
  const dataDir = resolveCliDataDir(opts, override)
  const lock = inspectDaemonLock(dataDir)
  if (lock.status !== 'live') {
    if (!opts.loadDaemon) throw new Error('Daemon bundle loader unavailable')
    const loader = await opts.loadDaemon()
    const handled = await loader.runDaemonOfflineCommand([
      'devices',
      ...(sub ? [sub] : []),
      ...argv,
      ...(override ? [] : ['--data-dir', dataDir]),
    ])
    if (!handled) {
      throw new Error(
        'Usage: openpi devices <list|revoke <device-id>> [--data-dir <path>] [--json]'
      )
    }
    return
  }
  const platform = opts.platform ?? process.platform
  const controlSocketPath = resolveLiveControlSocket(dataDir, lock.info.controlSocketPath, opts)
  if (platform === 'win32' || !controlSocketPath) {
    throw new Error(
      'Daemon is running without an accessible control socket; stop it first to manage devices offline.'
    )
  }
  if (sub === 'list' && rest.length === 0) {
    const res = await sendControlRequest(controlSocketPath, { op: 'devices.list' }, { platform })
    if (res.kind !== 'ok') {
      throw new Error(
        `Failed to list devices via control socket (${res.kind === 'error' ? res.error : (res.kind === 'unavailable' && res.reason) || res.kind}); stop the daemon first to manage devices offline.`
      )
    }
    const devices = controlDeviceItemSchema.array().parse(res.result)
    writeOut(
      json
        ? JSON.stringify({ devices })
        : devices
            .map((d) => `${d.id}\t${d.revokedAt ? 'revoked' : 'active'}\t${d.name}`)
            .join('\n') || 'No paired devices.'
    )
    return
  }
  if (sub === 'revoke' && rest.length === 1 && /^[1-9]\d*$/.test(rest[0])) {
    const deviceId = Number(rest[0])
    const res = await sendControlRequest(
      controlSocketPath,
      { op: 'devices.revoke', deviceId },
      { platform }
    )
    if (res.kind !== 'ok') {
      throw new Error(
        `Failed to revoke device via control socket (${res.kind === 'error' ? res.error : (res.kind === 'unavailable' && res.reason) || res.kind}); stop the daemon first to manage devices offline.`
      )
    }
    writeOut(JSON.stringify({ event: 'device_revoked', deviceId }))
    return
  }
  throw new Error('Usage: openpi devices <list|revoke <device-id>> [--data-dir <path>] [--json]')
}

export async function runWorkspaceCommand(
  sub: string | undefined,
  argv: readonly string[],
  opts: CliRuntimeOptions = {}
): Promise<void> {
  const writeOut = opts.stdout ?? ((line: string) => console.log(line))
  const { dataDir: override, json, rest } = readDataDirAndJsonFlags(argv)
  const dataDir = resolveCliDataDir(opts, override)
  const lock = inspectDaemonLock(dataDir)
  if (lock.status !== 'live') {
    if (!opts.loadDaemon) throw new Error('Daemon bundle loader unavailable')
    const loader = await opts.loadDaemon()
    const handled = await loader.runDaemonOfflineCommand([
      'workspace',
      ...(sub ? [sub] : []),
      ...argv,
      ...(override ? [] : ['--data-dir', dataDir]),
    ])
    if (!handled) {
      throw new Error('Usage: openpi workspace <add <path>|list> [--data-dir <path>] [--json]')
    }
    return
  }
  const platform = opts.platform ?? process.platform
  const controlSocketPath = resolveLiveControlSocket(dataDir, lock.info.controlSocketPath, opts)
  if (platform === 'win32' || !controlSocketPath) {
    throw new Error(
      'Daemon is running without an accessible control socket; stop it first to manage workspaces offline.'
    )
  }
  if (sub === 'list' && rest.length === 0) {
    const res = await sendControlRequest(controlSocketPath, { op: 'workspace.list' }, { platform })
    if (res.kind !== 'ok') {
      throw new Error(
        `Failed to list workspaces via control socket (${res.kind === 'error' ? res.error : (res.kind === 'unavailable' && res.reason) || res.kind}); stop the daemon first to manage workspaces offline.`
      )
    }
    const workspaces = controlWorkspaceItemSchema.array().parse(res.result)
    writeOut(
      json
        ? JSON.stringify({ workspaces })
        : workspaces.map((w) => w.path).join('\n') || 'No workspaces registered.'
    )
    return
  }
  if (sub === 'add' && rest.length === 1 && !rest[0].startsWith('--')) {
    const rawTarget = rest[0]
    const targetPath = /^ssh:/i.test(rawTarget) ? rawTarget : path.resolve(rawTarget)
    const res = await sendControlRequest(
      controlSocketPath,
      { op: 'workspace.add', path: targetPath },
      { platform }
    )
    if (res.kind !== 'ok') {
      throw new Error(
        `Failed to add workspace via control socket (${res.kind === 'error' ? res.error : (res.kind === 'unavailable' && res.reason) || res.kind}); stop the daemon first to manage workspaces offline.`
      )
    }
    writeOut(
      JSON.stringify({
        event: 'workspace_added',
        ...(typeof res.result === 'object' && res.result ? res.result : { path: rest[0] }),
      })
    )
    return
  }
  throw new Error('Usage: openpi workspace <add <path>|list> [--data-dir <path>] [--json]')
}
