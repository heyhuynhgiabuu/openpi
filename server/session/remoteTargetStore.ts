import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import {
  displayNameForWorkspaceLocation,
  formatRemoteWorkspaceKey,
} from '../../src/lib/workspaceLocation'

/**
 * SQLite persistence for Phase 9.1 SSH remote targets (`remote_targets` table)
 * and SSH workspace rows in `workspaces`. Zero `electron` imports.
 */

export const detectedRemotePlatformSchema = z.object({
  platform: z.enum(['linux', 'android', 'darwin', 'windows']),
  arch: z.enum(['x64', 'arm64']),
  home: z.string(),
  shell: z.enum(['cmd', 'powershell']).optional(),
  warnings: z.array(z.string()).default([]),
})
export type DetectedRemotePlatform = z.infer<typeof detectedRemotePlatformSchema>

export interface RemoteTargetRecord {
  id: string
  label: string
  host: string
  user: string | null
  port: number | null
  identityFile: string | null
  configFile: string | null
  loginShell: boolean
  hostKeyAlias: string
  detectedPlatform: DetectedRemotePlatform | null
  createdAt: string
  lastConnectedAt: string | null
}

export interface SaveRemoteTargetInput {
  id?: string
  label: string
  host: string
  user?: string | null
  port?: number | null
  identityFile?: string | null
  configFile?: string | null
  loginShell?: boolean
}

export interface SshTargetConfig {
  host: string
  user?: string
  port?: number
  identityFile?: string
  configFile?: string
  knownHostsFile: string
  hostKeyAlias: string
  loginShell?: boolean
}

interface RawTargetRow {
  id: string
  label: string
  host: string
  user: string | null
  port: number | null
  identity_file: string | null
  config_file: string | null
  login_shell: number
  host_key_alias: string
  detected_platform_json: string | null
  created_at: string
  last_connected_at: string | null
}

function parsePlatform(json: string | null): DetectedRemotePlatform | null {
  if (!json) return null
  try {
    const parsed = detectedRemotePlatformSchema.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function rowToRecord(row: RawTargetRow): RemoteTargetRecord {
  return {
    id: row.id,
    label: row.label,
    host: row.host,
    user: row.user,
    port: row.port !== null ? Number(row.port) : null,
    identityFile: row.identity_file,
    configFile: row.config_file,
    loginShell: Number(row.login_shell) !== 0,
    hostKeyAlias: row.host_key_alias,
    detectedPlatform: parsePlatform(row.detected_platform_json),
    createdAt: row.created_at,
    lastConnectedAt: row.last_connected_at,
  }
}

export function hostKeyAliasForTarget(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9_-]/g, '-')
  return `openpi-ssh-${safe}`
}

function expandLocalTilde(filePath: string): string {
  if (filePath === '~') return os.homedir()
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return path.join(os.homedir(), filePath.slice(2))
  }
  return filePath
}

export function toSshTargetConfig(
  record: RemoteTargetRecord,
  knownHostsFile: string
): SshTargetConfig {
  const config: SshTargetConfig = {
    host: record.host,
    knownHostsFile,
    hostKeyAlias: record.hostKeyAlias,
    loginShell: record.loginShell,
  }
  if (record.user) config.user = record.user
  if (record.port !== null) config.port = record.port
  if (record.identityFile) config.identityFile = expandLocalTilde(record.identityFile)
  if (record.configFile) config.configFile = expandLocalTilde(record.configFile)
  return config
}

export interface RemoteTargetStore {
  readonly knownHostsFile: string
  listTargets(): Promise<RemoteTargetRecord[]>
  getTarget(id: string): Promise<RemoteTargetRecord | null>
  saveTarget(input: SaveRemoteTargetInput): Promise<RemoteTargetRecord>
  deleteTarget(id: string): Promise<boolean>
  updateDetectedPlatform(id: string, platform: DetectedRemotePlatform): Promise<void>
  upsertRemoteWorkspace(targetId: string, remoteCwd: string): Promise<string>
  resolveSshTarget(id: string): Promise<SshTargetConfig | null>
}

export function createRemoteTargetStore(
  db: SqliteDatabase,
  knownHostsFile: string
): RemoteTargetStore {
  const getTarget = async (id: string): Promise<RemoteTargetRecord | null> => {
    const row = await db.get<RawTargetRow>('select * from remote_targets where id = ?', id)
    return row ? rowToRecord(row) : null
  }

  return {
    knownHostsFile,
    async listTargets(): Promise<RemoteTargetRecord[]> {
      const rows = await db.all<RawTargetRow>(
        'select * from remote_targets order by coalesce(last_connected_at, created_at) desc, label asc'
      )
      return rows.map(rowToRecord)
    },
    getTarget,
    async saveTarget(input: SaveRemoteTargetInput): Promise<RemoteTargetRecord> {
      const id = input.id?.trim() || crypto.randomUUID().slice(0, 12)
      const existing = await getTarget(id)
      const now = new Date().toISOString()
      const alias = existing?.hostKeyAlias ?? hostKeyAliasForTarget(id)
      const label = input.label.trim() || input.host.trim()
      const host = input.host.trim()
      if (!host) throw new Error('SSH target host is required')
      const user = input.user?.trim() || null
      const port = input.port ?? null
      const identityFile = input.identityFile?.trim() || null
      const configFile = input.configFile?.trim() || null
      const loginShell = input.loginShell === false ? 0 : 1

      const connectionChanged =
        existing !== null &&
        (existing.host !== host ||
          existing.user !== user ||
          existing.port !== port ||
          existing.identityFile !== identityFile ||
          existing.configFile !== configFile)

      await db.run(
        `insert into remote_targets(
           id, label, host, user, port, identity_file, config_file,
           login_shell, host_key_alias, created_at
         ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do update set
           label = excluded.label,
           host = excluded.host,
           user = excluded.user,
           port = excluded.port,
           identity_file = excluded.identity_file,
           config_file = excluded.config_file,
           login_shell = excluded.login_shell,
           detected_platform_json = case when ? then null else remote_targets.detected_platform_json end,
           last_connected_at = case when ? then null else remote_targets.last_connected_at end`,
        id,
        label,
        host,
        user,
        port,
        identityFile,
        configFile,
        loginShell,
        alias,
        existing?.createdAt ?? now,
        connectionChanged ? 1 : 0,
        connectionChanged ? 1 : 0
      )
      const saved = await getTarget(id)
      if (!saved) throw new Error(`Failed to save remote target ${id}`)
      return saved
    },
    async deleteTarget(id: string): Promise<boolean> {
      const count = await db.runCounted('delete from remote_targets where id = ?', id)
      return count > 0
    },
    async updateDetectedPlatform(id: string, platform: DetectedRemotePlatform): Promise<void> {
      await db.run(
        'update remote_targets set detected_platform_json = ?, last_connected_at = ? where id = ?',
        JSON.stringify(platform),
        new Date().toISOString(),
        id
      )
    },
    async upsertRemoteWorkspace(targetId: string, remoteCwd: string): Promise<string> {
      const target = await getTarget(targetId)
      if (!target) throw new Error(`Unknown SSH target: ${targetId}`)
      const key = formatRemoteWorkspaceKey(targetId, remoteCwd)
      const displayName = displayNameForWorkspaceLocation(key, target.label)
      await db.run(
        `insert into workspaces(path, display_name, last_opened_at, remote_target_id, remote_cwd)
         values (?, ?, ?, ?, ?)
         on conflict(path) do update set
           display_name = excluded.display_name,
           last_opened_at = excluded.last_opened_at,
           remote_target_id = excluded.remote_target_id,
           remote_cwd = excluded.remote_cwd`,
        key,
        displayName,
        new Date().toISOString(),
        targetId,
        remoteCwd.trim()
      )
      return key
    },
    async resolveSshTarget(id: string): Promise<SshTargetConfig | null> {
      const record = await getTarget(id)
      return record ? toSshTargetConfig(record, knownHostsFile) : null
    },
  }
}
