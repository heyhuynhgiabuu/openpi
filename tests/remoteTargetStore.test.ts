import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import {
  createRemoteTargetStore,
  hostKeyAliasForTarget,
  toSshTargetConfig,
} from '../electron/session/remoteTargetStore'
import { runMigrations } from '../electron/session/sessionMigration'
import { upsertWorkspace } from '../electron/session/sessionQueries'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

let db: SqliteDatabase

beforeEach(async () => {
  db = await openNodeSqliteDatabase(':memory:')
  await runMigrations(db)
})

afterEach(async () => {
  await db.close()
})

describe('remoteTargetStore', () => {
  it('saves, lists, updates, resolves, and deletes SSH targets', async () => {
    const store = createRemoteTargetStore(db, '/tmp/known_hosts')
    const saved = await store.saveTarget({
      label: 'Devbox',
      host: 'dev.internal',
      user: 'ubuntu',
      port: 2222,
      identityFile: path.join(os.homedir(), '.ssh/id_ed25519'),
      loginShell: true,
    })

    expect(saved.hostKeyAlias).toBe(hostKeyAliasForTarget(saved.id))
    expect(saved.loginShell).toBe(true)

    const listed = await store.listTargets()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.id).toBe(saved.id)

    const sshConfig = toSshTargetConfig(saved, '/tmp/known_hosts')
    expect(sshConfig).toEqual({
      host: 'dev.internal',
      user: 'ubuntu',
      port: 2222,
      identityFile: path.join(os.homedir(), '.ssh/id_ed25519'),
      knownHostsFile: '/tmp/known_hosts',
      hostKeyAlias: saved.hostKeyAlias,
      loginShell: true,
    })

    await store.updateDetectedPlatform(saved.id, {
      platform: 'linux',
      arch: 'arm64',
      home: '/home/ubuntu',
      warnings: [],
    })
    const updated = await store.getTarget(saved.id)
    expect(updated?.detectedPlatform).toMatchObject({ platform: 'linux', arch: 'arm64' })
    expect(updated?.lastConnectedAt).toBeTruthy()

    const resolved = await store.resolveSshTarget(saved.id)
    expect(resolved?.host).toBe('dev.internal')

    expect(await store.deleteTarget(saved.id)).toBe(true)
    expect(await store.resolveSshTarget(saved.id)).toBeNull()
  })

  it('upserts remote workspace rows linked to remote_targets', async () => {
    const store = createRemoteTargetStore(db, '/tmp/known_hosts')
    const saved = await store.saveTarget({ label: 'Build', host: 'build.lan' })
    const key = await store.upsertRemoteWorkspace(saved.id, '/srv/openpi')
    expect(key).toBe(formatRemoteWorkspaceKey(saved.id, '/srv/openpi'))

    const row = await db.get<{
      path: string
      display_name: string
      remote_target_id: string
      remote_cwd: string
    }>(
      'select path, display_name, remote_target_id, remote_cwd from workspaces where path = ?',
      key
    )
    expect(row).toEqual({
      path: key,
      display_name: 'Build:openpi',
      remote_target_id: saved.id,
      remote_cwd: '/srv/openpi',
    })

    // Re-opening the remote workspace via upsertWorkspace must preserve the target-qualified label.
    await upsertWorkspace(db, key)
    const afterReopen = await db.get<{ display_name: string }>(
      'select display_name from workspaces where path = ?',
      key
    )
    expect(afterReopen?.display_name).toBe('Build:openpi')
  })
})
