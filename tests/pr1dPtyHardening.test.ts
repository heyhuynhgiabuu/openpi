import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { createDetachedPtyBroker } from '../daemon/ptyHostClient'
import { createNdjsonLineReader } from '../daemon/ptyNdjson'
import { createLocalPtyBroker } from '../daemon/ptyRegistry'
import { resolvePtyHostSocketPath } from '../daemon/ptySocketPath'
import { PtyWsServer } from '../daemon/ptyWs'
import { cleanupPtyHostTestBundles, ensurePtyHostTestBundle } from './ptyHostTestBundle'

const nodeRequire = createRequire(import.meta.url)
const WebSocket = nodeRequire('ws') as typeof import('ws').default

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterAll(() => {
  cleanupPtyHostTestBundles()
})

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('PR 1d hardening', () => {
  it('handles split UTF-8 and multi-frame bursts over maxLineBytes while rejecting oversized lines/tails', () => {
    const lines: string[] = []
    let overflowed = 0
    const reader = createNdjsonLineReader({
      maxLineBytes: 1024 * 1024,
      onLine: (l) => lines.push(l),
      onOverflow: () => {
        overflowed += 1
      },
    })
    const emojiBuf = Buffer.from('hi-😀\n', 'utf8')
    reader(emojiBuf.subarray(0, 5))
    reader(emojiBuf.subarray(5))
    expect(lines).toEqual(['hi-😀'])
    expect(overflowed).toBe(0)

    // 4 x 600 KiB frames (2.4 MiB total) in one chunk must succeed when each line < 1 MiB.
    const bigLine = 'a'.repeat(600 * 1024)
    reader(Buffer.from(`${bigLine}\n`.repeat(4), 'utf8'))
    expect(lines).toHaveLength(5)
    expect(overflowed).toBe(0)

    const ov1: Error[] = []
    createNdjsonLineReader({ maxLineBytes: 16, onLine: () => {}, onOverflow: (e) => ov1.push(e) })(
      Buffer.from('x'.repeat(20) + '\n', 'utf8')
    )
    expect(ov1).toHaveLength(1)

    const ov2: Error[] = []
    createNdjsonLineReader({ maxLineBytes: 16, onLine: () => {}, onOverflow: (e) => ov2.push(e) })(
      Buffer.from('y'.repeat(17), 'utf8')
    )
    expect(ov2).toHaveLength(1)
  })

  it('buffers pre-subscription output/exit across delayed checkAccess and closes WS cleanly', async () => {
    const hooks: { data?: (d: string) => void; exit?: (c: number) => void } = {}
    const broker = createLocalPtyBroker(() => ({
      write: () => {},
      resize: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => {},
      onData: (cb) => ((hooks.data = cb), () => {}),
      onExit: (cb) => ((hooks.exit = cb), () => {}),
    }))
    const info = await broker.create({ cwd: '/tmp', cols: 80, rows: 24 })
    const att = await broker.attach(info.id)
    if (!att) throw new Error('expected attachment')
    hooks.data?.('before-sub')
    hooks.exit?.(9)
    expect(att.alive).toBe(false)
    expect(att.exitCode).toBe(9)
    const flushed: string[] = []
    att.onData((d) => flushed.push(d))
    expect(flushed.join('')).toBe('before-sub')
    att.detach()

    let checkCalls = 0
    const ptyWs = new PtyWsServer({
      isControlEnabled: () => true,
      isDeviceActive: async () => {
        checkCalls += 1
        if (checkCalls === 2) {
          hooks.data?.('during-check')
          hooks.exit?.(12)
        }
        return true
      },
      authorizeCwd: async (cwd) => cwd,
      broker,
    })
    const info2 = await broker.create({ cwd: '/tmp', cols: 80, rows: 24 })
    const server = http.createServer()
    server.on('upgrade', (req, sock, head) => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      ptyWs.handleUpgrade(req, sock, head, { expectedHosts: new Set([`127.0.0.1:${port}`]) })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const ticket = ptyWs.mintTicket(1, { mode: 'attach', ptyId: info2.id, cwd: '/tmp' })
    const messages: string[] = []
    try {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${port}/api/v1/pty/${info2.id}/attach?ticket=${ticket.ticket}`,
          { headers: { origin: `http://127.0.0.1:${port}` } }
        )
        ws.on('message', (raw) => messages.push(raw.toString('utf8')))
        ws.once('close', () => resolve())
        ws.once('error', reject)
      })
      expect(messages.some((m) => m.includes('during-check'))).toBe(true)
      expect(messages.some((m) => m.includes('"type":"exit"') && m.includes('12'))).toBe(true)
    } finally {
      ptyWs.closeAll()
      server.close()
      broker.killAll()
    }
  })

  it.skipIf(process.platform === 'win32')(
    'exits detached pty-host after last PTY exits while disconnected, and emits -1 on crash only',
    async () => {
      const dataDir = makeTempDir('coca-ph-idle-')
      const wsDir = makeTempDir('coca-ph-idle-ws-')
      fs.chmodSync(dataDir, 0o700)
      const socketPath = resolvePtyHostSocketPath(dataDir, { createDir: true })
      if (!socketPath) throw new Error('expected POSIX socket path')
      const scriptPath = await ensurePtyHostTestBundle()
      const broker = createDetachedPtyBroker({
        dataDir,
        socketPath,
        ptyHostScriptPath: scriptPath,
        idleExitMs: 200,
        allowLocalFallback: false,
      })
      const info = await broker.create({ cwd: wsDir, cols: 80, rows: 24 })
      const att = await broker.attach(info.id)
      let seen = ''
      att?.onData((d) => {
        seen += d
      })
      att?.write('echo BYE_IDLE && sleep 0.2 && exit\r')
      await new Promise<void>((resolve, reject) => {
        const dl = Date.now() + 5_000
        const iv = setInterval(() => {
          if (seen.includes('BYE_IDLE')) {
            clearInterval(iv)
            resolve()
          } else if (Date.now() > dl) {
            clearInterval(iv)
            reject(new Error(`no echo: ${seen}`))
          }
        }, 30)
      })
      att?.detach()
      await broker.disconnect()

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 8_000
        const iv = setInterval(() => {
          if (!fs.existsSync(socketPath) && !fs.existsSync(`${socketPath}.lock`)) {
            clearInterval(iv)
            resolve()
          } else if (Date.now() > deadline) {
            clearInterval(iv)
            reject(new Error('detached pty-host did not idle-exit and release lockfile'))
          }
        }, 50)
      })

      const fakeDir = makeTempDir('coca-ph-crash-')
      fs.chmodSync(fakeDir, 0o700)
      const fakeSock = path.join(fakeDir, 'fake.sock')
      const ptyId = '22222222-2222-4222-8222-222222222222'
      const sockets: net.Socket[] = []
      const fakeSrv = net.createServer((sock) => {
        sockets.push(sock)
        const reader = createNdjsonLineReader({
          maxLineBytes: 65_536,
          onLine: (line) => {
            const req = JSON.parse(line) as { id: number; type: string }
            if (req.type === 'attach') {
              sock.write(
                `${JSON.stringify({ type: 'res', id: req.id, ok: true, data: { ptyId, scrollback: '', alive: true, exitCode: null } })}\n`
              )
            }
          },
          onOverflow: () => sock.destroy(),
        })
        sock.on('data', reader)
      })
      await new Promise<void>((r) =>
        fakeSrv.listen(fakeSock, () => (fs.chmodSync(fakeSock, 0o600), r()))
      )
      try {
        const crashBroker = createDetachedPtyBroker({
          dataDir: fakeDir,
          socketPath: fakeSock,
          ptyHostScriptPath: scriptPath,
          allowLocalFallback: false,
        })
        const cAtt = await crashBroker.attach(ptyId)
        const codes: number[] = []
        cAtt?.onExit((c) => codes.push(c))
        for (const s of sockets) s.destroy()
        await new Promise((r) => setTimeout(r, 100))
        expect(codes).toEqual([-1])

        const cleanBroker = createDetachedPtyBroker({
          dataDir: fakeDir,
          socketPath: fakeSock,
          ptyHostScriptPath: scriptPath,
          allowLocalFallback: false,
        })
        const okAtt = await cleanBroker.attach(ptyId)
        const cleanCodes: number[] = []
        okAtt?.onExit((c) => cleanCodes.push(c))
        await cleanBroker.disconnect()
        await new Promise((r) => setTimeout(r, 100))
        expect(cleanCodes).toEqual([])
      } finally {
        fakeSrv.close()
      }
    },
    15_000
  )

  it('pauses underlying PTY only when all attachments pause (multi-attach safe)', async () => {
    let pauses = 0
    let resumes = 0
    const broker = createLocalPtyBroker(() => ({
      write: () => {},
      resize: () => {},
      pause: () => (pauses += 1),
      resume: () => (resumes += 1),
      kill: () => {},
      onData: () => () => {},
      onExit: () => () => {},
    }))
    const info = await broker.create({ cwd: '/tmp', cols: 80, rows: 24 })
    const a1 = await broker.attach(info.id)
    const a2 = await broker.attach(info.id)
    if (!a1 || !a2) throw new Error('expected two attachments')
    pauses = 0
    resumes = 0
    a1.pause()
    expect(pauses).toBe(0)
    expect(resumes).toBe(0)
    a2.pause()
    expect(pauses).toBe(1)
    a1.resume()
    expect(resumes).toBe(1)
    a1.pause()
    expect(pauses).toBe(2)
    a1.detach()
    expect(resumes).toBe(1)
    a2.detach()
    expect(resumes).toBe(2)
    broker.killAll()
  })
})
