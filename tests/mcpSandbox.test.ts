import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { loadDurableMcpConfig } from '../server/pi/durable/mcpConfig'
import { wrapStdioMcpCommand } from '../server/services/mcpSandbox'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('stdio MCP sandbox confinement', () => {
  it('validates stdio MCP sandbox flag and blocks project overrides from flipping it', () => {
    const dir = makeTempDir('coca-mcp-cfg-')
    const agentDir = path.join(dir, 'agent')
    const ws = path.join(dir, 'ws')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.mkdirSync(path.join(ws, '.pi'), { recursive: true })
    fs.writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          globalSrv: { command: 'node', args: ['srv.js'] },
          badFlag: { command: 'node', args: ['bad.js'], sandbox: 'nope' },
        },
      })
    )
    fs.writeFileSync(
      path.join(ws, '.pi', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          globalSrv: { sandbox: false },
          projectFull: { command: 'node', args: ['proj.js'], sandbox: false },
        },
      })
    )
    const loaded = loadDurableMcpConfig({ agentDir, workspacePath: ws, projectTrusted: true })
    const globalSrv = loaded.servers.find((s) => s.name === 'globalSrv')
    expect(globalSrv && globalSrv.transport === 'stdio' ? globalSrv.sandbox : undefined).toBe(true)
    expect(loaded.servers.find((s) => s.name === 'projectFull')).toBeUndefined()
    expect(loaded.servers.find((s) => s.name === 'badFlag')).toBeUndefined()
    expect(loaded.errors.some((e) => e.includes('invalid "sandbox"'))).toBe(true)
    expect(loaded.errors.some((e) => e.includes('cannot override "sandbox"'))).toBe(true)
    expect(loaded.errors.some((e) => e.includes('cannot configure "sandbox"'))).toBe(true)
  })

  it('rejects pre-created symlinks in global MCP sandbox temp root and overrides host cache env vars', () => {
    const tmp = makeTempDir('coca-mcp-sbx-')
    const outside = makeTempDir('coca-mcp-outside-')
    const first = wrapStdioMcpCommand({
      name: 'docs',
      command: 'npx',
      args: ['-y', '@example/mcp'],
      cwd: undefined,
      processEnv: {
        PATH: '/usr/bin',
        COCA_MASTER_KEY: 'secret-master',
        OPENPI_TOKEN: 'secret-openpi',
        OPENAI_API_KEY: 'sk-leak',
        npm_config_cache: '/readonly/host/npm-cache',
        UV_CACHE_DIR: '/readonly/host/uv-cache',
        XDG_CACHE_HOME: '/readonly/host/xdg-cache',
      },
      serverEnv: { MCP_CUSTOM_TOKEN: 'keep-me' },
      sandboxEnabled: true,
      platform: 'darwin',
      baseTmpDir: tmp,
      probe: () => ({ active: true, backend: 'macos-seatbelt', scope: 'filesystem' }),
    })
    expect(first.sandboxed).toBe(true)
    expect(first.cwd).toContain('coca-mcp-')
    expect(first.command).toBe('/usr/bin/sandbox-exec')
    expect(first.args[1]).not.toContain('(allow file-write* (subpath "/")')
    expect(first.args[1]).toContain('coca-mcp-')
    expect(first.env.COCA_MASTER_KEY).toBeUndefined()
    expect(first.env.OPENPI_TOKEN).toBeUndefined()
    expect(first.env.OPENAI_API_KEY).toBeUndefined()
    expect(first.env.MCP_CUSTOM_TOKEN).toBe('keep-me')
    // Sandbox cache env vars MUST override host env values.
    expect(first.env.npm_config_cache).toContain(first.env.TMPDIR)
    expect(first.env.UV_CACHE_DIR).toContain(first.env.TMPDIR)
    expect(first.env.XDG_CACHE_HOME).toContain(first.env.TMPDIR)

    // Pre-planted symlink at deterministic path MUST throw.
    const symlinkBase = makeTempDir('coca-mcp-sym-')
    const created = wrapStdioMcpCommand({
      name: 'symlink-target',
      command: 'node',
      args: ['-e', '0'],
      cwd: undefined,
      processEnv: { PATH: '/usr/bin' },
      serverEnv: {},
      sandboxEnabled: true,
      platform: 'darwin',
      baseTmpDir: symlinkBase,
      probe: () => ({ active: true, backend: 'macos-seatbelt', scope: 'filesystem' }),
    })
    const createdDir = fs.readdirSync(symlinkBase).find((name) => name.startsWith('coca-mcp-'))
    expect(created.sandboxed).toBe(true)
    expect(createdDir).toBeTruthy()
    const targetPath = path.join(symlinkBase, createdDir ?? '')
    fs.rmSync(targetPath, { recursive: true, force: true })
    fs.symlinkSync(outside, targetPath)
    expect(() =>
      wrapStdioMcpCommand({
        name: 'symlink-target',
        command: 'node',
        args: ['-e', '0'],
        cwd: undefined,
        processEnv: { PATH: '/usr/bin' },
        serverEnv: {},
        sandboxEnabled: true,
        platform: 'darwin',
        baseTmpDir: symlinkBase,
        probe: () => ({ active: true, backend: 'macos-seatbelt', scope: 'filesystem' }),
      })
    ).toThrow(/symlink|unsafe/i)

    // Pre-planted symlink at deterministic openpi-sb-<hash>/cache MUST throw too.
    const cacheSymBase = makeTempDir('coca-mcp-cachesym-')
    const seeded = wrapStdioMcpCommand({
      name: 'cache-sym',
      command: 'node',
      args: ['-e', '0'],
      cwd: undefined,
      processEnv: { PATH: '/usr/bin' },
      serverEnv: {},
      sandboxEnabled: true,
      platform: 'darwin',
      baseTmpDir: cacheSymBase,
      probe: () => ({ active: true, backend: 'macos-seatbelt', scope: 'filesystem' }),
    })
    const cachePath = path.join(seeded.env.TMPDIR, 'cache')
    fs.rmSync(cachePath, { recursive: true, force: true })
    fs.symlinkSync(outside, cachePath)
    expect(() =>
      wrapStdioMcpCommand({
        name: 'cache-sym',
        command: 'node',
        args: ['-e', '0'],
        cwd: undefined,
        processEnv: { PATH: '/usr/bin' },
        serverEnv: {},
        sandboxEnabled: true,
        platform: 'darwin',
        baseTmpDir: cacheSymBase,
        probe: () => ({ active: true, backend: 'macos-seatbelt', scope: 'filesystem' }),
      })
    ).toThrow(/symlink|unsafe/i)

    // Linux argv wrapping check with fake bwrap binary.
    const fakeBwrap = path.join(tmp, 'bwrap')
    fs.writeFileSync(fakeBwrap, '#!/bin/sh\n', { mode: 0o755 })
    const linuxWrapped = wrapStdioMcpCommand({
      name: 'docs',
      command: 'uvx',
      args: ['mcp-server'],
      cwd: undefined,
      processEnv: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-ant', UV_CACHE_DIR: '/bad' },
      serverEnv: { LOCAL_OPT: '1' },
      sandboxEnabled: true,
      platform: 'linux',
      bwrapPath: fakeBwrap,
      baseTmpDir: tmp,
      probe: () => ({ active: true, backend: 'linux-bwrap', scope: 'filesystem' }),
    })
    expect(linuxWrapped.sandboxed).toBe(true)
    expect(linuxWrapped.cwd).toContain('coca-mcp-')
    expect(linuxWrapped.command).toBe(fakeBwrap)
    expect(linuxWrapped.args).toContain('--die-with-parent')
    expect(linuxWrapped.args.slice(-3)).toEqual(['--', 'uvx', 'mcp-server'])
    expect(linuxWrapped.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(linuxWrapped.env.UV_CACHE_DIR).toContain(linuxWrapped.env.TMPDIR)
    expect(linuxWrapped.env.LOCAL_OPT).toBe('1')
  })

  it.skipIf(process.platform !== 'darwin')(
    'runs a real cwd=undefined global stdio MCP command inside macOS Seatbelt',
    () => {
      const tmp = makeTempDir('coca-mcp-real-')
      const wrapped = wrapStdioMcpCommand({
        name: 'real-global',
        command: process.execPath,
        args: [
          '-e',
          'process.stdout.write(JSON.stringify({ tmp: process.env.TMPDIR, cwd: process.cwd(), canary: process.env.COCA_CANARY ?? null }))',
        ],
        cwd: undefined,
        processEnv: { PATH: process.env.PATH ?? '/usr/bin', COCA_CANARY: 'hidden' },
        serverEnv: {},
        sandboxEnabled: true,
        platform: 'darwin',
        baseTmpDir: tmp,
      })
      const out = execFileSync(wrapped.command, wrapped.args, {
        cwd: wrapped.cwd,
        env: wrapped.env,
        encoding: 'utf8',
      })
      expect(JSON.parse(out)).toEqual({
        tmp: wrapped.env.TMPDIR,
        cwd: wrapped.cwd,
        canary: null,
      })
    }
  )
})
