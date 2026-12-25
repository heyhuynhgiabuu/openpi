import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildDeviceRpcMethods } from '../daemon/rpc/deviceMethods'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'

let activeDb: UnifiedDatabase | null = null
const tempDirs: string[] = []

afterEach(async () => {
  await activeDb?.close()
  activeDb = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('daemon devices.* RPC', () => {
  it('strips tokenHash, omits beginPairing, enforces protected/self/control guards, and revokes via RemoteAuth', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-devrpc-')))
    tempDirs.push(root)
    activeDb = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
    const store = await RemoteDeviceStore.open(activeDb.db)
    const auth = new RemoteAuth(store)
    const revokedEvents: number[] = []
    auth.onRevoke((id) => revokedEvents.push(id))

    const pairDevice = async (name: string) => {
      const { code } = auth.beginPairing()
      const res = await auth.pair(code, name, '127.0.0.1')
      if (!res.ok) throw new Error('pair failed')
      const row = await auth.verify(res.deviceToken)
      if (!row) throw new Error('verify failed')
      return { id: row.id, token: res.deviceToken }
    }

    const localAttach = await pairDevice('local-desktop')
    const spoofedLocal = await pairDevice('local-desktop')
    const caller = await pairDevice('MacBook')

    let controlEnabled = false
    const rpc = createRpcDispatcher({
      methods: new Map(
        buildDeviceRpcMethods({
          auth,
          deviceStore: store,
          localAttachDeviceId: localAttach.id,
        })
      ),
      isControlEnabled: () => controlEnabled,
      resolveDeviceRole: async () => 'owner',
    })

    // beginPairing must never be exposed over HTTP RPC.
    expect((await rpc.dispatch('devices.beginPairing', {}, { deviceId: caller.id })).status).toBe(
      501
    )

    // devices.list strips tokenHash and identifies exact currentDeviceId + protectedDeviceId.
    const listRes = await rpc.dispatch('devices.list', {}, { deviceId: caller.id })
    expect(listRes.status).toBe(200)
    const listData = (
      listRes.body as {
        data: {
          devices: Array<Record<string, unknown>>
          currentDeviceId: number
          protectedDeviceId: number | null
        }
      }
    ).data
    expect(listData.currentDeviceId).toBe(caller.id)
    expect(listData.protectedDeviceId).toBe(localAttach.id)
    expect(listData.devices).toHaveLength(3)
    for (const dev of listData.devices) {
      expect('tokenHash' in dev).toBe(false)
    }

    // Revoke requires controlEnabled === true.
    expect(
      (await rpc.dispatch('devices.revoke', { deviceId: spoofedLocal.id }, { deviceId: caller.id }))
        .status
    ).toBe(403)
    controlEnabled = true

    // Exact localAttachDeviceId is protected (403); self-revoke is blocked (409).
    const protRes = await rpc.dispatch(
      'devices.revoke',
      { deviceId: localAttach.id },
      { deviceId: caller.id }
    )
    expect(protRes.status).toBe(403)
    expect((protRes.body as { error: string }).error).toBe('cannot_revoke_local_desktop')

    const selfRes = await rpc.dispatch(
      'devices.revoke',
      { deviceId: caller.id },
      { deviceId: caller.id }
    )
    expect(selfRes.status).toBe(409)
    expect((selfRes.body as { error: string }).error).toBe('cannot_revoke_current_device')

    // A spoofed row merely named 'local-desktop' IS revocable and fires RemoteAuth revoke listeners.
    const okRes = await rpc.dispatch(
      'devices.revoke',
      { deviceId: spoofedLocal.id },
      { deviceId: caller.id }
    )
    expect(okRes.status).toBe(200)
    expect(revokedEvents).toEqual([spoofedLocal.id])
    expect(await auth.verify(spoofedLocal.token)).toBeNull()

    // Already revoked / unknown returns 404.
    expect(
      (await rpc.dispatch('devices.revoke', { deviceId: spoofedLocal.id }, { deviceId: caller.id }))
        .status
    ).toBe(404)
  })
})
