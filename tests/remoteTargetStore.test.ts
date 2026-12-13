import fs from 'node:fs'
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
import { buildSessionInfo } from '../electron/session/sessionEntries'
import { setWorkspaceTrust, upsertWorkspace } from '../electron/session/sessionQueries'
import { upsertDurableSessionRow, upsertJsonlSessionRow } from '../electron/session/sessionUpsert'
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

  it('preserves the remote label through session upserts and trust writes', async () => {
    const store = createRemoteTargetStore(db, '/tmp/known_hosts')
    const saved = await store.saveTarget({ label: 'Build', host: 'build.lan' })
    const key = await store.upsertRemoteWorkspace(saved.id, '/srv/openpi')
    const name = async () =>
      (
        await db.get<{ display_name: string }>(
          'select display_name from workspaces where path = ?',
          key
        )
      )?.display_name

    await upsertDurableSessionRow(db, {
      path: '/sessions/durable-1.jsonl',
      sessionId: 'durable-1',
      cwd: key,
      title: 'durable session',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      durableConversationId: 7,
    })
    expect(await name()).toBe('Build:openpi')

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-jsonl-'))
    const file = path.join(dir, 's.jsonl')
    fs.writeFileSync(
      file,
      JSON.stringify({
        type: 'session',
        id: 'j1',
        cwd: key,
        timestamp: '2026-01-01T00:00:00.000Z',
      }) + '\n'
    )
    const info = buildSessionInfo(file)
    expect(info).not.toBeNull()
    if (info) await upsertJsonlSessionRow(db, info, 0, () => {})
    expect(await name()).toBe('Build:openpi')
    fs.rmSync(dir, { recursive: true, force: true })

    await setWorkspaceTrust(db, key, true)
    expect(await name()).toBe('Build:openpi')
  })

  it('still updates the display name for a local workspace', async () => {
    const local = path.join(os.tmpdir(), 'localws')
    await db.run("insert into workspaces(path, display_name) values (?, 'OldLabel')", local)
    await upsertDurableSessionRow(db, {
      path: '/sessions/durable-2.jsonl',
      sessionId: 'durable-2',
      cwd: local,
      title: 'local session',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      durableConversationId: 8,
    })
    expect(
      (
        await db.get<{ display_name: string }>(
          'select display_name from workspaces where path = ?',
          local
        )
      )?.display_name
    ).toBe('localws')
  })
})
