import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRegistry } from '@earendil-works/pi-durable'
import type { McpAuthProvider } from '@earendil-works/pi-mcp/oauth'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startMcpServers } from '../electron/pi/durable/mcp'
import { mcpExtensionName, mcpNamespace, mcpToolName } from '../electron/pi/durable/mcpConfig'

const FIXTURE = resolve(__dirname, 'fixtures/mcp-stdio-server.js')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('durable MCP per-server namespaces & collision safety', () => {
  it('gives distinct namespaces and extension names when sanitization collides (foo-bar vs foo_bar)', () => {
    expect(mcpNamespace('foo-bar')).not.toBe(mcpNamespace('foo_bar'))
    expect(mcpExtensionName('foo-bar')).not.toBe(mcpExtensionName('foo_bar'))
    expect(mcpToolName('foo-bar', 'echo')).not.toBe(mcpToolName('foo_bar', 'echo'))
    expect(mcpNamespace('plain')).toBe('mcp__plain')
  })

  it('registers per-server namespaces with pending: true without blocking startup, then swaps in tools', async () => {
    const workspacePath = mkdtempSync(join(tmpdir(), 'openpi-mcp-ns-'))
    dirs.push(workspacePath)
    const registry = createRegistry()
    const warnings: string[] = []
    const handle = startMcpServers(
      registry,
      [
        {
          name: 'fixture-a',
          transport: 'stdio',
          command: process.execPath,
          args: [FIXTURE],
          env: {},
          enabled: true,
          exposure: 'codemode',
          timeoutMs: 60_000,
        },
        {
          name: 'broken-b',
          transport: 'stdio',
          command: 'definitely-not-a-real-command-xyz',
          args: [],
          env: {},
          enabled: true,
          exposure: 'codemode',
          timeoutMs: 60_000,
        },
      ],
      workspacePath,
      (msg) => warnings.push(msg)
    )
    try {
      const extAName = mcpExtensionName('fixture-a')
      const extBName = mcpExtensionName('broken-b')
      const before = registry.snapshot().installed()
      const extA = before.find((e) => e.name === extAName)
      const extB = before.find((e) => e.name === extBName)
      expect(extA?.namespaces?.[0]).toMatchObject({
        name: mcpNamespace('fixture-a'),
        pending: true,
      })
      expect(extB?.namespaces?.[0]).toMatchObject({
        name: mcpNamespace('broken-b'),
        pending: true,
      })

      await handle.ready

      const after = registry.snapshot().installed()
      const readyA = after.find((e) => e.name === extAName)
      const failedB = after.find((e) => e.name === extBName)
      expect(readyA?.namespace ?? readyA?.namespaces?.[0]).toMatchObject({
        name: mcpNamespace('fixture-a'),
        pending: false,
      })
      expect(readyA?.tools?.some((t) => t.name === mcpToolName('fixture-a', 'echo'))).toBe(true)
      expect(readyA?.tools?.[0]?.namespace?.name).toBe(mcpNamespace('fixture-a'))
      expect(failedB?.namespaces?.[0]?.pending).toBe(false)
      expect(warnings.some((w) => w.includes('broken-b'))).toBe(true)
    } finally {
      await handle.close()
    }
  })

  it('releases OAuth auth providers after failed HTTP connect and on bridge close', async () => {
    const failingServer = http.createServer((_req, res) => {
      res.statusCode = 500
      res.end('fail')
    })
    const pendingRes: http.ServerResponse[] = []
    const hangingServer = http.createServer((req, res) => {
      pendingRes.push(res)
      req.on('close', () => {
        if (!res.writableEnded) res.end()
      })
    })
    await new Promise<void>((r) => failingServer.listen(0, '127.0.0.1', r))
    await new Promise<void>((r) => hangingServer.listen(0, '127.0.0.1', r))
    const failAddr = failingServer.address()
    const hangAddr = hangingServer.address()
    if (!failAddr || typeof failAddr === 'string' || !hangAddr || typeof hangAddr === 'string') {
      throw new Error('Expected TCP addresses')
    }
    try {
      const settledFail = vi.fn(async () => undefined)
      const failProvider: McpAuthProvider = { token: async () => undefined, settled: settledFail }
      const releaseFail = vi.fn()
      const handle1 = startMcpServers(
        createRegistry(),
        [
          {
            name: 'http-fail',
            transport: 'http',
            url: `http://127.0.0.1:${failAddr.port}/mcp`,
            headers: {},
            enabled: true,
            exposure: 'codemode',
            timeoutMs: 5_000,
          },
        ],
        undefined,
        undefined,
        undefined,
        undefined,
        {
          createAuthProvider: () => failProvider,
          releaseAuthProvider: releaseFail,
        }
      )
      await handle1.ready
      expect(settledFail).toHaveBeenCalledTimes(1)
      expect(releaseFail).toHaveBeenCalledWith(failProvider)
      await handle1.close()

      const settledHang = vi.fn(async () => undefined)
      const hangProvider: McpAuthProvider = { token: async () => undefined, settled: settledHang }
      const releaseHang = vi.fn()
      const handle2 = startMcpServers(
        createRegistry(),
        [
          {
            name: 'http-hang',
            transport: 'http',
            url: `http://127.0.0.1:${hangAddr.port}/mcp`,
            headers: {},
            enabled: true,
            exposure: 'codemode',
            timeoutMs: 5_000,
          },
        ],
        undefined,
        undefined,
        undefined,
        undefined,
        {
          createAuthProvider: () => hangProvider,
          releaseAuthProvider: releaseHang,
        }
      )
      await new Promise((r) => setTimeout(r, 30))
      for (const res of pendingRes) {
        if (!res.writableEnded) res.end()
      }
      await handle2.close()
      expect(settledHang).toHaveBeenCalled()
      expect(releaseHang).toHaveBeenCalledWith(hangProvider)
    } finally {
      for (const res of pendingRes) {
        if (!res.writableEnded) res.end()
      }
      await new Promise<void>((r) => failingServer.close(() => r()))
      await new Promise<void>((r) => hangingServer.close(() => r()))
    }
  })
})
