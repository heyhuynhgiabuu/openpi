import path from 'node:path'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { openUnifiedDatabase } from '../server/services/unifiedDb'
import { readDataDirAndJsonFlags } from './cliFlags'
import { withDataDirOverride } from './envVars'
import { resolveHeadlessHostConfig } from './hostConfig'
import { acquireDaemonLock } from './lock'

export interface OfflineCliOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly version?: string
  readonly stdout?: (line: string) => void
}

async function withOfflineDb<T>(
  options: OfflineCliOptions,
  dataDirOverride: string | undefined,
  fn: (db: Awaited<ReturnType<typeof openUnifiedDatabase>>['db']) => Promise<T>
): Promise<T> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const effectiveEnv = dataDirOverride ? withDataDirOverride(env, dataDirOverride) : env
  const hostConfig = resolveHeadlessHostConfig({
    env: effectiveEnv,
    platform,
    version: options.version ?? '0.11.1',
  })
  const lock = acquireDaemonLock(hostConfig.dataDir, {
    version: hostConfig.version,
    state: 'starting',
  })
  try {
    const unifiedDb = await openUnifiedDatabase(path.join(hostConfig.dataDir, 'openpi.sqlite'), {
      recoverOnCorrupt: false,
    })
    try {
      return await fn(unifiedDb.db)
    } finally {
      await unifiedDb.close()
    }
  } finally {
    lock.release()
  }
}

export async function runWorkspaceListOffline(
  argv: readonly string[],
  options: OfflineCliOptions = {}
): Promise<
  Array<{
    path: string
    displayName: string
    sessionCount: number
    lastOpenedAt: string | null
  }>
> {
  const writeOut = options.stdout ?? ((line: string) => console.log(line))
  const { dataDir, rest } = readDataDirAndJsonFlags(argv)
  if (rest.length > 0) {
    throw new Error('Usage: coca workspace list [--data-dir <path>] [--json]')
  }
  const items = await withOfflineDb(options, dataDir, async (db) => {
    const index = await SessionIndexStore.open(db)
    const rows = await index.listWorkspaces()
    return rows.map((ws) => ({
      path: ws.path,
      displayName: ws.displayName,
      sessionCount: ws.sessionCount,
      lastOpenedAt: ws.lastOpenedAt,
    }))
  })
  writeOut(JSON.stringify({ event: 'workspaces', workspaces: items }))
  return items
}

export async function runDevicesOfflineCommand(
  subcommand: string | undefined,
  argv: readonly string[],
  options: OfflineCliOptions = {}
): Promise<void> {
  const writeOut = options.stdout ?? ((line: string) => console.log(line))
  const { dataDir, rest } = readDataDirAndJsonFlags(argv)

  if (subcommand === 'list') {
    if (rest.length > 0) {
      throw new Error('Usage: coca devices list [--data-dir <path>] [--json]')
    }
    const devices = await withOfflineDb(options, dataDir, async (db) => {
      const store = await RemoteDeviceStore.open(db)
      const rows = await store.list()
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: row.createdAt,
        lastSeenAt: row.lastSeenAt,
        revokedAt: row.revokedAt,
      }))
    })
    writeOut(JSON.stringify({ event: 'devices', devices }))
    return
  }

  if (subcommand === 'revoke') {
    if (rest.length !== 1 || !/^[1-9]\d*$/.test(rest[0])) {
      throw new Error('Usage: coca devices revoke <device-id> [--data-dir <path>]')
    }
    const deviceId = Number(rest[0])
    await withOfflineDb(options, dataDir, async (db) => {
      const store = await RemoteDeviceStore.open(db)
      const auth = new RemoteAuth(store)
      const revoked = await auth.revokeDevice(deviceId)
      if (!revoked) {
        throw new Error(`Device ${deviceId} not found or already revoked`)
      }
    })
    writeOut(JSON.stringify({ event: 'device_revoked', deviceId }))
    return
  }

  throw new Error('Usage: coca devices <list|revoke <device-id>> [--data-dir <path>] [--json]')
}
