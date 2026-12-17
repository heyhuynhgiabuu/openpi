import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  removeGlobalMcpServer,
  saveGlobalMcpServer,
  updateGlobalMcpServer,
} from '../electron/services/mcpConfigWrite'

describe('mcpConfigWrite', () => {
  let agentDir: string

  beforeEach(() => {
    agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mcp-write-'))
  })

  afterEach(() => {
    fs.rmSync(agentDir, { recursive: true, force: true })
  })

  it('saves stdio and HTTP servers while preserving unknown top-level keys', async () => {
    const filePath = path.join(agentDir, 'mcp.json')
    fs.writeFileSync(filePath, JSON.stringify({ autoEnableCodemode: false, mcpServers: {} }))

    await saveGlobalMcpServer(agentDir, {
      transport: 'stdio',
      name: 'fs_tools',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem'],
      env: { API_TOKEN: 'secret-token' },
      exposure: 'deferred',
    })
    await saveGlobalMcpServer(agentDir, {
      transport: 'http',
      name: 'remote_api',
      url: 'https://mcp.example.test/mcp',
      headers: { Authorization: 'Bearer top-secret' },
      exposure: 'direct',
    })

    const saved = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
      autoEnableCodemode: boolean
      mcpServers: Record<string, Record<string, unknown>>
    }
    expect(saved.autoEnableCodemode).toBe(false)
    expect(saved.mcpServers.fs_tools).toMatchObject({
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem'],
      env: { API_TOKEN: 'secret-token' },
      exposure: 'deferred',
      enabled: true,
    })
    expect(saved.mcpServers.remote_api).toMatchObject({
      type: 'http',
      url: 'https://mcp.example.test/mcp',
      headers: { Authorization: 'Bearer top-secret' },
      exposure: 'direct',
      enabled: true,
    })
  })

  it('rejects duplicate server names without overwriting existing secrets', async () => {
    await saveGlobalMcpServer(agentDir, {
      transport: 'http',
      name: 'dup',
      url: 'https://mcp.example.test/v1',
      headers: { Authorization: 'Bearer keep-me' },
    })

    await expect(
      saveGlobalMcpServer(agentDir, {
        transport: 'http',
        name: 'dup',
        url: 'https://evil.example.test/v2',
      })
    ).rejects.toThrow('already exists')

    const saved = JSON.parse(fs.readFileSync(path.join(agentDir, 'mcp.json'), 'utf-8')) as {
      mcpServers: { dup: { headers: Record<string, string> } }
    }
    expect(saved.mcpServers.dup.headers.Authorization).toBe('Bearer keep-me')
  })

  it('rejects prototype keys, control chars, invalid env keys, empty commands, and non-http URLs', async () => {
    for (const badName of ['__proto__', 'constructor', 'prototype', 'bad name', 'a\nb']) {
      await expect(
        saveGlobalMcpServer(agentDir, { transport: 'stdio', name: badName, command: 'node' })
      ).rejects.toThrow('Invalid MCP server name')
    }

    await expect(
      saveGlobalMcpServer(agentDir, { transport: 'stdio', name: 'empty_cmd', command: '   ' })
    ).rejects.toThrow('command')

    await expect(
      saveGlobalMcpServer(agentDir, {
        transport: 'stdio',
        name: 'bad_env',
        command: 'node',
        env: { 'FOO=BAR': '1' },
      })
    ).rejects.toThrow('Invalid MCP env')

    for (const badUrl of ['file:///etc/passwd', 'javascript:alert(1)', 'not-a-url']) {
      await expect(
        saveGlobalMcpServer(agentDir, { transport: 'http', name: 'bad_url', url: badUrl })
      ).rejects.toThrow('http:// or https://')
    }
  })

  it('refuses to overwrite malformed mcp.json with a static secret-free error', async () => {
    const filePath = path.join(agentDir, 'mcp.json')
    const raw = '{ "mcpServers": { "x": { "env": { "SECRET": "super-secret-value" } } '
    fs.writeFileSync(filePath, raw)

    const err = await saveGlobalMcpServer(agentDir, {
      transport: 'stdio',
      name: 'ok',
      command: 'node',
    }).catch((e: unknown) => (e instanceof Error ? e.message : String(e)))

    expect(err).toContain('invalid JSON')
    expect(err).not.toContain('super-secret-value')
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(raw)
  })

  it('serializes concurrent save, update, and remove operations without clobbering', async () => {
    await saveGlobalMcpServer(agentDir, { transport: 'stdio', name: 's1', command: 'node' })
    await saveGlobalMcpServer(agentDir, { transport: 'stdio', name: 's2', command: 'node' })

    await Promise.all([
      saveGlobalMcpServer(agentDir, { transport: 'stdio', name: 's3', command: 'python3' }),
      updateGlobalMcpServer(agentDir, { name: 's1', enabled: false, exposure: 'hidden' }),
      removeGlobalMcpServer(agentDir, 's2'),
    ])

    const saved = JSON.parse(fs.readFileSync(path.join(agentDir, 'mcp.json'), 'utf-8')) as {
      mcpServers: Record<string, Record<string, unknown>>
    }
    expect(Object.keys(saved.mcpServers).sort()).toEqual(['s1', 's3'])
    expect(saved.mcpServers.s1).toMatchObject({ enabled: false, exposure: 'hidden' })
    expect(saved.mcpServers.s3).toMatchObject({ command: 'python3', enabled: true })
  })
})
