import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInteractiveDaemonHandles } from '../daemon/runtimeInteractive'
import { handleUploadPutStream } from '../daemon/uploadHttp'
import { DaemonUploadStore } from '../daemon/uploadStore'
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
    // SAFETY: `/api/pair` contract returns `{ deviceToken: string }` on HTTP 200.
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
    // SAFETY: `/api/uploads/ticket` contract returns `{ ticket: string }` on HTTP 200.
    const { ticket } = (await ticketRes.json()) as { ticket: string }
    const uploadsDir = path.join(dataDir, 'uploads')

    const status = await new Promise<number>((resolve, reject) => {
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
      void vi
        .waitFor(() => expect(fs.readdirSync(uploadsDir)).toHaveLength(1), { timeout: 5_000 })
        .then(() => auth.revokeDevice(deviceId), reject)
    })

    expect(status).toBe(401)
    expect(fs.readdirSync(uploadsDir)).toEqual([])
  })

  it('does not resolve early or commit when revoked while awaiting isDeviceActive on end', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-up-end-')))
    cleanups.push(async () => {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    })
    const uploads = new DaemonUploadStore({ dataDir: root })
    const { ticket } = uploads.mintTicket(7, {
      cwd: '/repo',
      rootCwd: '/repo',
      mimeType: 'image/png',
      maxBytes: 1024,
    })

    const deferred: { resolve: ((active: boolean) => void) | null } = { resolve: null }
    let checkCount = 0
    const isDeviceActive = async (): Promise<boolean> => {
      checkCount += 1
      if (checkCount === 1) return true
      return new Promise<boolean>((resolve) => {
        deferred.resolve = resolve
      })
    }

    const req = Object.assign(new EventEmitter(), {
      headers: { 'content-type': 'image/png' },
      rawHeaders: ['content-type', 'image/png'],
      destroy: () => undefined,
    })
    let statusCode = 0
    let body = ''
    const res = Object.assign(new EventEmitter(), {
      headersSent: false,
      writeHead(code: number) {
        statusCode = code
        this.headersSent = true
      },
      end(chunk?: string) {
        body = chunk ?? ''
      },
    })

    let settled = false
    const putPromise = handleUploadPutStream(
      { uploads, isControlEnabled: () => true, isDeviceActive },
      ticket,
      // SAFETY: fake IncomingMessage implements the subset read by `handleUploadPutStream`.
      req as unknown as IncomingMessage,
      // SAFETY: fake ServerResponse implements the subset called by `respond`.
      res as unknown as ServerResponse
    ).then(() => {
      settled = true
    })

    await Promise.resolve()
    await Promise.resolve()
    req.emit('data', PNG_HEADER)
    req.emit('end')
    await vi.waitFor(() => expect(deferred.resolve).not.toBeNull(), { timeout: 2_000 })

    // Revoke while end-of-body check is suspended; promise must stay pending until check resolves.
    uploads.dropDevice(7)
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)

    // Even if the stale DB lookup returned `true`, `revoked` forces 401 and deletes the temp file.
    deferred.resolve?.(true)
    await putPromise
    expect(statusCode).toBe(401)
    expect(JSON.parse(body)).toEqual({ error: 'unauthorized' })
    expect(fs.readdirSync(uploads.stagingDir)).toEqual([])
  })
})
