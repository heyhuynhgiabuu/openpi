import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { createMultiHarnessEnvironment } from '../electron/pi/durable/multiHarnessSetup'
import { TOOL_SEARCH_EXTENSION_NAME } from '../electron/pi/durable/toolSearch'
import { inspectMcpAndBuiltins } from '../electron/services/mcpStatus'

const FIXTURE_MCP = path.join(import.meta.dirname, 'fixtures', 'mcp-stdio-server.js')
const dirs: string[] = []

function makeEnv() {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-ts-settings-'))
  dirs.push(root)
  const agentDir = path.join(root, 'agent')
  const ws = path.join(root, 'ws')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(path.join(ws, '.pi'), { recursive: true })
  return { agentDir, ws }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('tool-search disable flag (-builtin:tool-search)', () => {
  it('skips installing tool_search globally and through MCP sync when disabled in user settings', async () => {
    const { agentDir, ws } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ extensions: ['-builtin:tool-search'] })
    )
    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          fixture: { type: 'stdio', command: process.execPath, args: [FIXTURE_MCP] },
        },
      })
    )
    const env = createMultiHarnessEnvironment(
      {
        storage: new MemoryStorage(),
        models: createModels(),
        userAgentDir: agentDir,
        initialWorkspacePath: ws,
        useLocalDaemon: false,
        policy: false,
        browserAgent: { getBridge: () => null },
      },
      () => null,
      BACKGROUND_CONTEXT
    )
    await env.installCodingTools()
    const closeMcp = await env.installMcp()
    await env.installDesktopTools()
    try {
      const names = env.registry
        .snapshot()
        .installed()
        .map((ext) => ext.name)
      expect(names).not.toContain(TOOL_SEARCH_EXTENSION_NAME)
    } finally {
      await closeMcp?.()
    }

    const status = inspectMcpAndBuiltins({
      agentDir,
      cwd: ws,
      workspaceTrusted: true,
      runtime: 'durable',
    })
    expect(status.builtins.find((b) => b.id === 'tool-search')).toMatchObject({
      enabled: false,
      activeByDefault: false,
    })
  })

  it('excludes tool-search only for trusted projects that disable it', async () => {
    const { agentDir, ws } = makeEnv()
    writeFileSync(
      path.join(ws, '.pi', 'settings.json'),
      JSON.stringify({ extensions: ['-builtin:tool-search'] })
    )
    let trusted = false
    const env = createMultiHarnessEnvironment(
      {
        storage: new MemoryStorage(),
        models: createModels(),
        userAgentDir: agentDir,
        isWorkspaceTrusted: () => trusted,
        useLocalDaemon: false,
        policy: false,
      },
      () => null,
      BACKGROUND_CONTEXT
    )
    await env.installCodingTools()
    expect(env.foreignMcpExtensionsFor(ws)).not.toContain(TOOL_SEARCH_EXTENSION_NAME)
    trusted = true
    expect(env.foreignMcpExtensionsFor(ws)).toContain(TOOL_SEARCH_EXTENSION_NAME)
  })
})
