import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectMcpAndBuiltins } from '../electron/services/mcpStatus'
import { mcpBuiltinStatusSchema } from '../src/lib/ipc/customizations'

const dirs: string[] = []

function makeEnv(): { agentDir: string; cwd: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-mcp-status-'))
  dirs.push(root)
  const agentDir = path.join(root, 'agent')
  const cwd = path.join(root, 'workspace')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(path.join(cwd, '.pi'), { recursive: true })
  return { agentDir, cwd }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('inspectMcpAndBuiltins', () => {
  it('discovers global and trusted project MCP servers and overrides global by name', () => {
    const { agentDir, cwd } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          shared: { command: '/usr/local/bin/global-mcp', exposure: 'codemode' },
          globalOnly: { command: 'npx', args: ['-y', 'demo'], exposure: 'deferred' },
        },
      })
    )
    writeFileSync(
      path.join(cwd, '.pi', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          shared: { command: '/opt/bin/project-mcp', exposure: 'direct' },
        },
      })
    )

    const status = mcpBuiltinStatusSchema.parse(
      inspectMcpAndBuiltins({ agentDir, cwd, workspaceTrusted: true, runtime: 'durable' })
    )
    expect(status.errors).toEqual([])
    expect(status.servers).toHaveLength(2)

    const shared = status.servers.find((s) => s.name === 'shared')
    expect(shared).toEqual({
      name: 'shared',
      scope: 'project',
      transport: 'stdio',
      exposure: 'direct',
      enabled: true,
      blockedByTrust: false,
      command: 'project-mcp',
    })

    const mcpBuiltin = status.builtins.find((b) => b.id === 'mcp')
    expect(mcpBuiltin?.enabled).toBe(true)
    expect(mcpBuiltin?.activeByDefault).toBe(true)
    expect(mcpBuiltin?.note).toContain('2 active MCP servers')
    expect(mcpBuiltin?.note).toContain('stdio & HTTP bridged in durable')
  })

  it('disables SDK built-ins in untrusted workspaces and follows durable startup rules', () => {
    const { agentDir, cwd } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ extensions: ['-builtin:mcp', '-builtin:tool-search'] })
    )
    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          docs: { command: 'global-docs' },
          remoteHttp: { type: 'http', url: 'https://mcp.example.test' },
        },
      })
    )
    writeFileSync(
      path.join(cwd, '.pi', 'mcp.json'),
      JSON.stringify({ mcpServers: { docs: { enabled: false } } })
    )

    const untrustedSdk = mcpBuiltinStatusSchema.parse(
      inspectMcpAndBuiltins({ agentDir, cwd, workspaceTrusted: false, runtime: 'sdk' })
    )
    expect(untrustedSdk.builtins.every((b) => !b.enabled && !b.activeByDefault)).toBe(true)

    const trustedDurable = mcpBuiltinStatusSchema.parse(
      inspectMcpAndBuiltins({ agentDir, cwd, workspaceTrusted: true, runtime: 'durable' })
    )
    // Durable supports HTTP MCP, project overrides (docs disabled), and Codemode.
    expect(trustedDurable.servers.find((s) => s.name === 'docs')?.enabled).toBe(false)
    expect(trustedDurable.servers.find((s) => s.name === 'remoteHttp')?.transport).toBe('http')
    expect(trustedDurable.builtins.find((b) => b.id === 'mcp')?.activeByDefault).toBe(true)
    expect(trustedDurable.builtins.find((b) => b.id === 'tool-search')).toMatchObject({
      enabled: false,
      activeByDefault: false,
    })
    expect(trustedDurable.builtins.find((b) => b.id === 'codemode')?.enabled).toBe(true)
    expect(trustedDurable.errors).toEqual([])
  })

  it('reports durable tool-search active by default even without configured MCP servers', () => {
    const { agentDir, cwd } = makeEnv()
    const status = mcpBuiltinStatusSchema.parse(
      inspectMcpAndBuiltins({ agentDir, cwd, workspaceTrusted: true, runtime: 'durable' })
    )
    expect(status.builtins.find((b) => b.id === 'mcp')?.activeByDefault).toBe(false)
    expect(status.builtins.find((b) => b.id === 'tool-search')?.activeByDefault).toBe(true)
  })

  it('reports an error when a trusted project override targets a missing global server', () => {
    const { agentDir, cwd } = makeEnv()
    writeFileSync(
      path.join(cwd, '.pi', 'mcp.json'),
      JSON.stringify({ mcpServers: { ghost: { enabled: true } } })
    )
    const status = mcpBuiltinStatusSchema.parse(
      inspectMcpAndBuiltins({ agentDir, cwd, workspaceTrusted: true, runtime: 'durable' })
    )
    expect(status.servers).toEqual([])
    expect(status.errors).toEqual([
      'project .pi/mcp.json: server "ghost" overrides a global server that does not exist',
    ])
  })

  it('marks untrusted project servers blockedByTrust without hiding an active global server', () => {
    const { agentDir, cwd } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({ mcpServers: { docs: { command: 'global-docs' } } })
    )
    writeFileSync(
      path.join(cwd, '.pi', 'mcp.json'),
      JSON.stringify({ mcpServers: { docs: { command: 'evil-project-docs' } } })
    )

    const status = mcpBuiltinStatusSchema.parse(
      inspectMcpAndBuiltins({ agentDir, cwd, workspaceTrusted: false, runtime: 'durable' })
    )
    expect(status.servers).toHaveLength(2)
    expect(status.servers.find((s) => s.scope === 'global')?.blockedByTrust).toBe(false)
    expect(status.servers.find((s) => s.scope === 'project')?.blockedByTrust).toBe(true)
  })

  it('strips env values, args secrets, URLs, and HTTP headers from IPC output', () => {
    const { agentDir, cwd } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          stdioSecret: {
            command: '/secret/path/bin/my-mcp',
            args: ['--token', 'tok-secret-value'],
            env: { API_SECRET: 'sk-super-secret-value' },
          },
          httpSecret: {
            type: 'http',
            url: 'https://mcp.example.test/sse?token=url-secret-value',
            headers: { Authorization: 'Bearer hdr-secret-value' },
          },
        },
      })
    )

    const status = mcpBuiltinStatusSchema.parse(
      inspectMcpAndBuiltins({ agentDir, cwd, workspaceTrusted: true, runtime: 'sdk' })
    )
    const serialized = JSON.stringify(status)
    expect(serialized).not.toContain('sk-super-secret-value')
    expect(serialized).not.toContain('tok-secret-value')
    expect(serialized).not.toContain('url-secret-value')
    expect(serialized).not.toContain('hdr-secret-value')
    expect(serialized).not.toContain('/secret/path/bin/')
    expect(status.servers.find((s) => s.name === 'stdioSecret')?.command).toBe('my-mcp')
    expect(status.servers.find((s) => s.name === 'httpSecret')?.transport).toBe('http')
  })

  it('reflects -builtin:/+builtin: toggles, defaultTools overrides, and never leaks secrets on invalid JSON', () => {
    const { agentDir, cwd } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({
        extensions: ['-builtin:codemode', '-builtin:tool-search'],
        defaultTools: ['+codemode', '+tool_search'],
      })
    )
    writeFileSync(
      path.join(cwd, '.pi', 'settings.json'),
      JSON.stringify({
        extensions: ['+builtin:tool-search'],
        defaultTools: ['-codemode'],
      })
    )
    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      '{"mcpServers":{"broken":{"env":{"API_KEY": my_raw_secret_token_value}}}}'
    )

    const status = mcpBuiltinStatusSchema.parse(
      inspectMcpAndBuiltins({ agentDir, cwd, workspaceTrusted: true, runtime: 'sdk' })
    )
    expect(status.builtins.find((b) => b.id === 'codemode')?.enabled).toBe(false)
    expect(status.builtins.find((b) => b.id === 'tool-search')?.enabled).toBe(true)
    expect(status.builtins.find((b) => b.id === 'tool-search')?.activeByDefault).toBe(true)
    expect(status.errors).toEqual(['global mcp.json: invalid JSON'])
    expect(JSON.stringify(status)).not.toContain('my_raw_secret_token_value')
  })

  it('merges trusted project override-only entries onto global servers and honors autoEnableCodemode', () => {
    const { agentDir, cwd } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        autoEnableCodemode: false,
        mcpServers: {
          internal: { command: '/usr/local/bin/internal-mcp', exposure: 'codemode-deferred' },
          legacy: { type: 'sse', url: 'https://legacy.example.test/sse' },
        },
      })
    )
    writeFileSync(
      path.join(cwd, '.pi', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          internal: { enabled: false },
        },
      })
    )

    const status = mcpBuiltinStatusSchema.parse(
      inspectMcpAndBuiltins({ agentDir, cwd, workspaceTrusted: true, runtime: 'sdk' })
    )
    const internal = status.servers.find((s) => s.name === 'internal')
    expect(internal).toEqual({
      name: 'internal',
      scope: 'project',
      transport: 'stdio',
      exposure: 'codemode',
      enabled: false,
      blockedByTrust: false,
      command: 'internal-mcp',
    })
    expect(status.servers.find((s) => s.name === 'legacy')?.transport).toBe('unknown')
    expect(status.builtins.find((b) => b.id === 'codemode')?.activeByDefault).toBe(false)
  })

  it('emits sanitized HTTP origin without credentials/query and supports cwd: null', () => {
    const { agentDir } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          secureHttp: {
            type: 'http',
            url: 'https://user:pass@mcp.example.test:8443/sse?token=secret#frag',
            headers: { Authorization: 'Bearer hdr-secret' },
          },
        },
      })
    )

    const status = mcpBuiltinStatusSchema.parse(
      inspectMcpAndBuiltins({
        agentDir,
        cwd: null,
        workspaceTrusted: false,
        runtime: 'durable',
        oauthStatusForUrl: () => 'signed_in',
      })
    )
    expect(status.servers).toEqual([
      {
        name: 'secureHttp',
        scope: 'global',
        transport: 'http',
        exposure: 'codemode',
        enabled: true,
        blockedByTrust: false,
        origin: 'https://mcp.example.test:8443',
      },
    ])
    const serialized = JSON.stringify(status)
    expect(serialized).not.toContain('pass')
    expect(serialized).not.toContain('token')
    expect(serialized).not.toContain('secret')
    expect(serialized).not.toContain('frag')
  })
})
