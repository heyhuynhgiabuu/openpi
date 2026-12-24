import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptContext } from '@earendil-works/pi-ai'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { createRegistry, MemoryStorage } from '@earendil-works/pi-durable'
import { loadMcpExtension, startMcpServers } from '../server/pi/durable/mcp'
import { loadDurableMcpConfig } from '../server/pi/durable/mcpConfig'
import { MCP_ECHO_PREFIX } from './fixtures/mcp-stdio-server.js'
import { openTestMultiHarness } from './helpers/openTestMultiHarness'

const mcpReadyPromises = vi.hoisted(() => [] as Promise<void>[])

vi.mock('../server/pi/durable/mcp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/pi/durable/mcp')>()
  return {
    ...actual,
    startMcpServers: (...args: Parameters<typeof actual.startMcpServers>) => {
      const handle = actual.startMcpServers(...args)
      mcpReadyPromises.push(handle.ready)
      return handle
    },
  }
})

/**
 * Phase 8.2c: `.pi/mcp.json` parity. The bridge spawns the real fixture server over stdio, so these
 * tests cover config parsing, the trust gate, tool naming, and a genuine tool round trip.
 */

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
  mcpReadyPromises.length = 0
  root = await mkdtemp(join(tmpdir(), 'openpi-mcp-'))
  agentDir = join(root, 'agent')
  workspacePath = join(root, 'workspace')
  await mkdir(agentDir, { recursive: true })
  await mkdir(workspacePath, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('durable mcp bridge', () => {
  it('registers no tools for a hidden server', async () => {
    const bridge = await loadMcpExtension(
      [
        {
          name: 'fixture',
          transport: 'stdio',
          command: process.execPath,
          args: [FIXTURE],
          env: {},
          enabled: true,
          exposure: 'hidden',
          timeoutMs: 60_000,
        },
      ],
      workspacePath
    )
    expect(bridge.extension).toBeUndefined()
    await bridge.close()
  })

  it('registers the fixture tool as deferred and runs it', async () => {
    await writeMcpFile(join(agentDir, 'mcp.json'), { fixture: fixtureServer() })
    const config = loadDurableMcpConfig({ agentDir, workspacePath, projectTrusted: false })
    const bridge = await loadMcpExtension(config.servers, workspacePath)
    try {
      expect(bridge.errors).toEqual([])
      const tool = bridge.extension?.tools?.find(
        (candidate) => candidate.name === 'mcp__fixture__echo'
      )
      expect(tool).toBeDefined()
      // Not offered up front: `tool_search` loads it for the next request.
      expect(tool?.deferred).toBe(true)
      // The server's own schema and description reach the model, not an empty placeholder.
      expect(JSON.stringify(tool?.parameters ?? {})).toContain('text')
      expect(tool?.description.toLowerCase()).toContain('echo')

      const output = await tool?.execute(
        { text: 'hello' } as never,
        {
          diagnostic: () => {},
        } as never,
        {} as never
      )
      expect(JSON.stringify(output)).toContain(MCP_ECHO_PREFIX)
    } finally {
      await bridge.close()
    }
  })

  it('returns no extension when every server is disabled', async () => {
    const bridge = await loadMcpExtension(
      [
        {
          name: 'fixture',
          transport: 'stdio',
          command: process.execPath,
          args: [FIXTURE],
          env: {},
          enabled: false,
          exposure: 'codemode' as const,
          timeoutMs: 60_000,
        },
      ],
      workspacePath
    )
    expect(bridge.extension).toBeUndefined()
    expect(bridge.errors).toEqual([])
    await bridge.close()
  })

  it('reports a server that cannot start instead of throwing', async () => {
    const bridge = await loadMcpExtension(
      [
        {
          name: 'broken',
          transport: 'stdio',
          command: 'definitely-not-a-real-command-xyz',
          args: [],
          env: {},
          enabled: true,
          exposure: 'codemode' as const,
          timeoutMs: 60_000,
        },
      ],
      workspacePath
    )
    expect(bridge.extension).toBeUndefined()
    expect(bridge.errors[0]).toContain('broken')
    await bridge.close()
  })
})

describe('durable mcp exposure through tool_search', () => {
  it('lets the model find the deferred tool with tool_search and then call it', async () => {
    await writeMcpFile(join(agentDir, 'mcp.json'), { fixture: fixtureServer() })
    const faux = fauxProvider()
    const contexts: TranscriptContext[] = []
    const answer = () => fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' as const })
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('tool_search', { query: 'echo' }, { id: 's1' })], {
        stopReason: 'toolUse' as const,
      }),
      fauxAssistantMessage([fauxToolCall('mcp__fixture__echo', { text: 'hello' }, { id: 's2' })], {
        stopReason: 'toolUse' as const,
      }),
      (context) => {
        contexts.push(context)
        return answer()
      },
    ])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      cwd: workspacePath,
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      initialWorkspacePath: workspacePath,
      isWorkspaceTrusted: () => true,
      policy: false,
      codemode: false,
    })
    try {
      await Promise.all(mcpReadyPromises)
      const result = await harness.prompt(conversationId, 'call the fixture echo tool')
      expect(result.status).toBe('done')
      // The search result named the tool, and the tool's own output reached the model.
      const seen = JSON.stringify(contexts.at(-1) ?? {})
      expect(seen).toContain('mcp__fixture__echo')
      expect(seen).toContain(MCP_ECHO_PREFIX)
    } finally {
      await harness.close()
    }
  })
})

describe('durable mcp bridge cleanup', () => {
  it('kills the server process when listing its tools fails', async () => {
    const marker = join(workspacePath, 'started.log')
    const bridge = await loadMcpExtension(
      [
        {
          name: 'broken',
          transport: 'stdio',
          command: process.execPath,
          args: [FIXTURE],
          // The handshake succeeds and `tools/list` fails, so the client is connected but the
          // server never becomes a tracked session: only its own cleanup can end the process.
          env: { MCP_MARKER_FILE: marker, MCP_FAIL_TOOLS_LIST: '1' },
          enabled: true,
          exposure: 'codemode',
          timeoutMs: 60_000,
        },
      ],
      workspacePath
    )

    // The failure is reported as a warning, which is the documented behaviour.
    expect(bridge.errors.join(' ')).toMatch(/Method not found/)
    expect(bridge.extension).toBeUndefined()
    await bridge.close()

    // The server did start, so the assertion below is about a process that existed.
    const started = await readFile(marker, 'utf-8').catch(() => '')
    const pid = Number(started.match(/started (\d+)/)?.[1])
    expect(pid).toBeGreaterThan(0)
    // ...and it is gone. It died inside `connectServer`, when the failing listing closed the client:
    // this session was never tracked, so `bridge.close()` above could not have reached it.
    await expect.poll(() => processAlive(pid), { timeout: 5_000 }).toBe(false)
    // A 30s budget, not the default 5s: with the fix removed this poll runs its full 5s first, and a
    // default timeout would report a timeout instead of the assertion that actually failed.
  }, 30_000)

  it('restricts undeclarable MCP tools to codemode (callers: tools) so tool_search never promotes them', async () => {
    const bridge = await loadMcpExtension(
      [
        {
          name: 'fixture',
          transport: 'stdio',
          command: process.execPath,
          args: [FIXTURE],
          env: { MCP_INCLUDE_UNDECLARABLE: '1' },
          enabled: true,
          exposure: 'direct',
          timeoutMs: 60_000,
        },
      ],
      workspacePath
    )
    try {
      const echo = bridge.extension?.tools?.find((t) => t.name === 'mcp__fixture__echo')
      const bad = bridge.extension?.tools?.find((t) => t.name === 'mcp__fixture__vector_search')
      expect(echo?.deferred).not.toBe(true)
      expect(echo?.callers).toBeUndefined()
      expect(bad?.deferred).not.toBe(true)
      expect(bad?.callers).toEqual(['tools'])
      expect(bridge.errors).toEqual([
        expect.stringContaining(
          'fixture/vector_search: input schema has provider-incompatible property names; restricted to codemode'
        ),
      ])
    } finally {
      await bridge.close()
    }
  })

  it('registers per-server namespaces without blocking startup', async () => {
    const registry = createRegistry()
    const handle = startMcpServers(registry, [], undefined, () => undefined)
    await handle.ready
    await handle.close()
  })
})

/** Whether a pid is still running (`process.kill` with signal 0 only probes). */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
