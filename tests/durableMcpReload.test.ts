import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRegistry } from '@earendil-works/pi-durable'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mcpExtensionName } from '../electron/pi/durable/mcpConfig'
import { createWorkspaceMcpController } from '../electron/pi/durable/mcpWiring'

const startCalls: Array<{
  names: string[]
  cwd?: string
  scopeTag?: string
  close: ReturnType<typeof vi.fn>
}> = []

vi.mock('../electron/pi/durable/mcp', () => ({
  startMcpServers: vi.fn(
    (
      _registry: unknown,
      servers: ReadonlyArray<{ name: string; enabled: boolean; exposure: string }>,
      cwd?: string,
      _onWarn?: (msg: string) => void,
      scopeTag?: string
    ) => {
      const enabled = servers.filter((s) => s.enabled && s.exposure !== 'hidden')
      const close = vi.fn(async () => undefined)
      const extensionNames = enabled.map((s) => mcpExtensionName(s.name, scopeTag))
      startCalls.push({ names: enabled.map((s) => s.name), cwd, scopeTag, close })
      return { ready: Promise.resolve(), close, extensionNames, errors: [] }
    }
  ),
}))

describe('createWorkspaceMcpController.reloadGlobal', () => {
  let rootDir: string
  let agentDir: string
  let wsA: string
  let wsB: string

  beforeEach(() => {
    startCalls.length = 0
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mcp-reload-'))
    agentDir = path.join(rootDir, 'agent')
    wsA = path.join(rootDir, 'ws-a')
    wsB = path.join(rootDir, 'ws-b')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.mkdirSync(path.join(wsA, '.pi'), { recursive: true })
    fs.mkdirSync(path.join(wsB, '.pi'), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  it('closes old globalHandle, reloads new global servers, recomputes project shadows, and leaves untouched workspaces running', async () => {
    fs.writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          shared: { command: 'node', args: ['v1'], enabled: true, exposure: 'codemode' },
        },
      })
    )
    // wsA overrides `shared` to exposure: 'direct'
    fs.writeFileSync(
      path.join(wsA, '.pi', 'mcp.json'),
      JSON.stringify({ mcpServers: { shared: { exposure: 'direct' } } })
    )
    // wsB has an independent project server
    fs.writeFileSync(
      path.join(wsB, '.pi', 'mcp.json'),
      JSON.stringify({ mcpServers: { local_b: { command: 'python3', args: ['b.py'] } } })
    )

    const ctrl = createWorkspaceMcpController({
      registry: createRegistry(),
      userAgentDir: agentDir,
      toolsEnabled: true,
      isTrusted: () => true,
      localWorkspaceOf: (cwd) => cwd ?? '',
      warnedUntrusted: new Set(),
      diagnostics: [],
    })

    await ctrl.sync(wsA)
    await ctrl.sync(wsB)

    // Initial: global(shared), wsA(shared override), wsB(local_b)
    expect(startCalls).toHaveLength(3)
    const initialGlobalClose = startCalls[0].close
    const initialWsAClose = startCalls[1].close
    const initialWsBClose = startCalls[2].close
    expect(ctrl.foreignExtensionsFor(wsA)).toContain(mcpExtensionName('shared'))

    // Now update global `shared` to match wsA's exposure ('direct') and add `extra`
    fs.writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          shared: { command: 'node', args: ['v1'], enabled: true, exposure: 'direct' },
          extra: { type: 'http', url: 'https://mcp.example.test/mcp' },
        },
      })
    )

    await ctrl.reloadGlobal()

    // Old globalHandle closed; new globalHandle started with ['shared', 'extra']
    expect(initialGlobalClose).toHaveBeenCalledTimes(1)
    // wsA shadow changed (no longer diverges from global), so wsA resynced
    expect(initialWsAClose).toHaveBeenCalledTimes(1)
    expect(ctrl.foreignExtensionsFor(wsA)).not.toContain(mcpExtensionName('shared'))
    // wsB's independent project server was NOT restarted!
    expect(initialWsBClose).not.toHaveBeenCalled()
    expect(startCalls.some((c) => c.names.includes('extra') && c.scopeTag === undefined)).toBe(true)

    // forceWorkspaces: true restarts trusted project pools even when .pi/mcp.json did not change
    await ctrl.reloadGlobal({ forceWorkspaces: true })
    expect(initialWsBClose).toHaveBeenCalledTimes(1)

    await ctrl.close()
  })
})
