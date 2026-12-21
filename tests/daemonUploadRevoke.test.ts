import { request as httpRequest } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import { createInteractiveDaemonHandles } from '../daemon/runtimeInteractive'
import { RemoteAuth } from '../electron/remote/auth'
import { RemoteDeviceStore } from '../electron/remote/devices'
import { startRemoteServer } from '../electron/remote/server'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
])
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

describe('active streaming upload revocation', () => {
  it('aborts in-flight PUT upload immediately when device is revoked and removes partial file', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-up-rev-')))
    const dataDir = path.join(root, 'data')
    const wsDir = path.join(root, 'repo')
    fs.mkdirSync(dataDir, { recursive: true })
    fs.mkdirSync(wsDir, { recursive: true })

    const db = await openNodeSqliteDatabase(':memory:')
    const deviceStore = await RemoteDeviceStore.open(db)
    const auth = new RemoteAuth(deviceStore)
    const sessionIndex = await SessionIndexStore.open(db)
    await sessionIndex.upsertWorkspace(wsDir)

    const interactive = createInteractiveDaemonHandles({
      dataDir,
      auth,
      sessionIndex,
      getDb: () => db,
      isControlEnabled: () => true,
    })
    const unsubRevoke = auth.onRevoke((deviceId) => interactive.dropDevice(deviceId))
    const server = await startRemoteServer({
      auth,
      handlers: {},
      port: 0,
      host: '127.0.0.1',
      ticketRoutes: interactive.ticketRoutes,
    })
    const baseUrl = `http://127.0.0.1:${server.port}`
    cleanups.push(async () => {
      unsubRevoke()
      interactive.closeAll()
      await server.stop()
      await db.close()
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    })

    const { code } = auth.beginPairing()
    const pairRes = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ code, name: 'rev-dev' }),
    })
    const { deviceToken } = (await pairRes.json()) as { deviceToken: string }
    const deviceId = (await deviceStore.list()).find((d) => d.name === 'rev-dev')?.id ?? 0
    expect(deviceId).toBeGreaterThan(0)

    const ticketRes = await fetch(`${baseUrl}/api/uploads/ticket`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${deviceToken}`,
        origin: baseUrl,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ cwd: wsDir, fileName: 'a.png', mimeType: 'image/png', size: 1024 }),
    })
    const { ticket } = (await ticketRes.json()) as { ticket: string }

    const status = await new Promise<number>((resolve) => {
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: server.port,
          path: `/api/uploads/${ticket}`,
          method: 'PUT',
          headers: { origin: baseUrl, 'content-type': 'image/png' },
        },
        (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode ?? 0))
        }
      )
      req.on('error', () => resolve(0))
      req.write(PNG_HEADER)
      setTimeout(() => {
        void auth.revokeDevice(deviceId)
      }, 40)
    })

    expect(status).toBe(401)
    expect(fs.readdirSync(path.join(dataDir, 'uploads'))).toEqual([])
  })
})
