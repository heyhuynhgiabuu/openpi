import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadMcpExtension } from '../electron/pi/durable/mcp'
import { loadDurableMcpConfig, mcpToolName } from '../electron/pi/durable/mcpConfig'

let root = ''
let agentDir = ''
let workspacePath = ''

const FIXTURE = join(import.meta.dirname, 'fixtures', 'mcp-stdio-server.js')

async function writeMcpFile(filePath: string, servers: Record<string, unknown>): Promise<void> {
  await mkdir(join(filePath, '..'), { recursive: true })
  await writeFile(filePath, JSON.stringify({ mcpServers: servers }), 'utf-8')
}

function fixtureServer(): Record<string, unknown> {
  return {
    type: 'stdio',
    command: process.execPath,
    args: [FIXTURE],
    description: 'fixture server',
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'openpi-mcp-cfg-'))
  agentDir = join(root, 'agent')
  workspacePath = join(root, 'workspace')
  await mkdir(agentDir, { recursive: true })
  await mkdir(workspacePath, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('durable mcp config', () => {
  it('reads the global config and names tools with the Pi namespace prefix', async () => {
    await writeMcpFile(join(agentDir, 'mcp.json'), { fixture: fixtureServer() })
    const config = loadDurableMcpConfig({ agentDir, workspacePath, projectTrusted: false })
    expect(config.errors).toEqual([])
    expect(config.servers).toHaveLength(1)
    expect(config.servers[0]).toMatchObject({ name: 'fixture', command: process.execPath })
    expect(mcpToolName('fixture', 'echo')).toBe('mcp__fixture__echo')
  })

  it('ignores the project config unless the workspace is trusted', async () => {
    await writeMcpFile(join(workspacePath, '.pi', 'mcp.json'), { fixture: fixtureServer() })
    expect(
      loadDurableMcpConfig({ agentDir, workspacePath, projectTrusted: false }).servers
    ).toEqual([])
    expect(
      loadDurableMcpConfig({ agentDir, workspacePath, projectTrusted: true }).servers
    ).toHaveLength(1)
  })

  it('supports Streamable HTTP servers, project overrides, and reports malformed entries', async () => {
    await writeMcpFile(join(agentDir, 'mcp.json'), {
      remote: {
        type: 'http',
        url: 'https://example.test/mcp',
        headers: { Authorization: 'Bearer tok' },
        exposure: 'direct',
      },
      broken: { args: ['no-command'] },
    })
    await writeMcpFile(join(workspacePath, '.pi', 'mcp.json'), {
      remote: { enabled: false },
    })
    const untrusted = loadDurableMcpConfig({ agentDir, workspacePath, projectTrusted: false })
    expect(untrusted.servers).toHaveLength(1)
    expect(untrusted.servers[0]).toMatchObject({
      name: 'remote',
      transport: 'http',
      url: 'https://example.test/mcp',
      enabled: true,
      exposure: 'direct',
    })
    expect(untrusted.errors).toHaveLength(1)

    const trusted = loadDurableMcpConfig({ agentDir, workspacePath, projectTrusted: true })
    expect(trusted.servers).toHaveLength(1)
    expect(trusted.servers[0]).toMatchObject({
      name: 'remote',
      transport: 'http',
      enabled: false,
      exposure: 'direct',
    })
  })

  it('keeps the exposure setting and defaults to codemode', async () => {
    await writeMcpFile(join(agentDir, 'mcp.json'), {
      fixture: { ...fixtureServer(), exposure: 'hidden' },
      plain: fixtureServer(),
    })
    const config = loadDurableMcpConfig({ agentDir, workspacePath, projectTrusted: false })
    expect(config.servers.find((server) => server.name === 'fixture')?.exposure).toBe('hidden')
    expect(config.servers.find((server) => server.name === 'plain')?.exposure).toBe('codemode')
  })

  it('converts the configured timeout from seconds to milliseconds', async () => {
    await writeMcpFile(join(agentDir, 'mcp.json'), { fixture: { ...fixtureServer(), timeout: 5 } })
    const config = loadDurableMcpConfig({ agentDir, workspacePath, projectTrusted: false })
    expect(config.servers[0].timeoutMs).toBe(5000)
  })

  it('honors enabled: false', async () => {
    await writeMcpFile(join(agentDir, 'mcp.json'), {
      fixture: { ...fixtureServer(), enabled: false },
    })
    const config = loadDurableMcpConfig({ agentDir, workspacePath, projectTrusted: false })
    expect(config.servers[0].enabled).toBe(false)
  })

  it('sanitizes invalid JSON errors and skips global read when agentDir is empty', async () => {
    await writeFile(join(agentDir, 'mcp.json'), '{"secret":"sk-leak-value"', 'utf-8')
    const invalid = loadDurableMcpConfig({ agentDir, workspacePath, projectTrusted: false })
    expect(invalid.errors).toHaveLength(1)
    expect(invalid.errors[0]).toContain('invalid JSON')
    expect(invalid.errors[0]).not.toContain('sk-leak-value')

    const noAgentDir = loadDurableMcpConfig({
      agentDir: '',
      workspacePath,
      projectTrusted: false,
    })
    expect(noAgentDir.servers).toEqual([])
    expect(noAgentDir.errors).toEqual([])
  })

  it('connects to a Streamable HTTP MCP server, lists tools, and calls a tool', async () => {
    const server = createServer((req, res) => {
      if (req.method !== 'POST') {
        res.statusCode = 405
        res.end()
        return
      }
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
          id?: number | string
          method: string
          params?: { name?: string; arguments?: { text?: string } }
        }
        if (body.id === undefined) {
          res.statusCode = 202
          res.end()
          return
        }
        const reply = (result: unknown) => {
          res.statusCode = 200
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
        }
        if (body.method === 'initialize') {
          reply({
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'http-fixture', version: '1.0.0' },
          })
          return
        }
        if (body.method === 'tools/list') {
          reply({
            tools: [
              {
                name: 'ping',
                description: 'Echo over HTTP',
                inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
              },
            ],
          })
          return
        }
        if (body.method === 'tools/call') {
          reply({
            content: [{ type: 'text', text: `http:${body.params?.arguments?.text ?? ''}` }],
          })
          return
        }
        reply({})
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as AddressInfo).port
    const url = `http://127.0.0.1:${port}/mcp`
    try {
      const bridge = await loadMcpExtension(
        [
          {
            name: 'remote',
            transport: 'http',
            url,
            headers: {},
            enabled: true,
            exposure: 'direct',
            timeoutMs: 10_000,
          },
        ],
        workspacePath
      )
      try {
        expect(bridge.errors).toEqual([])
        expect(bridge.extension).toBeDefined()
        const tool = bridge.extension?.tools?.find((t) => t.name === 'mcp__remote__ping')
        expect(tool).toBeDefined()
        expect(tool?.deferred).toBeUndefined()
        const output = await tool?.execute(
          { text: 'world' } as never,
          { diagnostic: () => {} } as never,
          {} as never
        )
        expect(JSON.stringify(output)).toContain('http:world')
      } finally {
        await bridge.close()
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
