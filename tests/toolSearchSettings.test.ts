import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type TranscriptContext,
} from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { disabledCodemodeExtensionFor } from '../electron/pi/durable/codemodeWiring'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { createMultiHarnessEnvironment } from '../electron/pi/durable/multiHarnessSetup'
import { hasDeferredTools, TOOL_SEARCH_EXTENSION_NAME } from '../electron/pi/durable/toolSearch'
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

function offeredTools(ctx: TranscriptContext | undefined): string[] {
  const active = new Set<string>()
  for (const msg of ctx?.messages ?? []) {
    if (msg.role !== 'system') continue
    for (const removed of msg.toolsRemoved ?? []) active.delete(removed.name)
    for (const added of msg.toolsAdded ?? []) active.add(added.name)
  }
  return [...active]
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('tool-search disable flag (-builtin:tool-search)', () => {
  it('skips installing tool_search globally and through trusted project MCP sync', async () => {
    const { agentDir, ws } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ extensions: ['-builtin:tool-search'] })
    )
    writeFileSync(
      path.join(ws, '.pi', 'settings.json'),
      JSON.stringify({ extensions: ['+builtin:tool-search'] })
    )
    writeFileSync(
      path.join(ws, '.pi', 'mcp.json'),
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
        isWorkspaceTrusted: () => true,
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
      expect(hasDeferredTools(env.registry)).toBe(true)
      const names = env.registry
        .snapshot()
        .installed()
        .map((ext) => ext.name)
      expect(names).toContain('openpi.browser')
      expect(names).not.toContain(TOOL_SEARCH_EXTENSION_NAME)
    } finally {
      await closeMcp?.()
    }

    // Multi-harness keeps global -builtin:tool-search authoritative over project +builtin:tool-search.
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

  it('excludes tool-search on parent and spawned subagent only for trusted projects', async () => {
    const { agentDir, ws } = makeEnv()
    writeFileSync(
      path.join(ws, '.pi', 'settings.json'),
      JSON.stringify({ extensions: ['-builtin:tool-search'] })
    )
    const faux = fauxProvider()
    const parentTools: string[] = []
    const childTools: string[] = []
    let turn = 0
    faux.setResponses([
      (ctx) => {
        turn += 1
        parentTools.push(...offeredTools(ctx))
        return fauxAssistantMessage(
          [fauxToolCall('subagent', { title: 'Child Check', task: 'report tools' }, { id: 'c1' })],
          { stopReason: 'toolUse' }
        )
      },
      (ctx) => {
        turn += 1
        childTools.push(...offeredTools(ctx))
        return fauxAssistantMessage([fauxText('child ok')], { stopReason: 'stop' })
      },
      () => fauxAssistantMessage([fauxText('parent ok')], { stopReason: 'stop' }),
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      userAgentDir: agentDir,
      isWorkspaceTrusted: () => true,
      useLocalDaemon: false,
      codemode: false,
      policy: false,
    })
    try {
      const conv = await harness.createConversation({
        cwd: ws,
        model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      })
      await harness.prompt(conv.conversationId, 'check child', 'req-child')
      await harness.waitIdle()
      expect(turn).toBe(2)
      expect(parentTools).toContain('subagent')
      expect(parentTools).not.toContain('tool_search')
      expect(childTools).toContain('read')
      expect(childTools).not.toContain('tool_search')
    } finally {
      await harness.close()
    }
  })

  it('does not exclude tool-search for untrusted projects', async () => {
    const { agentDir, ws } = makeEnv()
    writeFileSync(
      path.join(ws, '.pi', 'settings.json'),
      JSON.stringify({ extensions: ['-builtin:tool-search'] })
    )
    const env = createMultiHarnessEnvironment(
      {
        storage: new MemoryStorage(),
        models: createModels(),
        userAgentDir: agentDir,
        isWorkspaceTrusted: () => false,
        useLocalDaemon: false,
        policy: false,
      },
      () => null,
      BACKGROUND_CONTEXT
    )
    await env.installCodingTools()
    expect(env.foreignMcpExtensionsFor(ws)).not.toContain(TOOL_SEARCH_EXTENSION_NAME)
  })

  it('installs tool-search on reloadMcp with 0 MCP servers after global -builtin:tool-search is removed', async () => {
    const { agentDir } = makeEnv()
    const settingsPath = path.join(agentDir, 'settings.json')
    writeFileSync(settingsPath, JSON.stringify({ extensions: ['-builtin:tool-search'] }))
    const env = createMultiHarnessEnvironment(
      {
        storage: new MemoryStorage(),
        models: createModels(),
        userAgentDir: agentDir,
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
      expect(hasDeferredTools(env.registry)).toBe(true)
      expect(
        env.registry
          .snapshot()
          .installed()
          .map((ext) => ext.name)
      ).not.toContain(TOOL_SEARCH_EXTENSION_NAME)

      writeFileSync(settingsPath, JSON.stringify({ extensions: [] }))
      await env.reloadMcp()
      expect(
        env.registry
          .snapshot()
          .installed()
          .map((ext) => ext.name)
      ).toContain(TOOL_SEARCH_EXTENSION_NAME)
    } finally {
      await closeMcp?.()
    }
  })

  it('honors global -builtin:codemode even when workspacePath is empty', () => {
    const { agentDir } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ extensions: ['-builtin:codemode'] })
    )
    expect(
      disabledCodemodeExtensionFor('codemode', { userAgentDir: agentDir, workspacePath: '' })
    ).toEqual(['codemode'])
    expect(
      disabledCodemodeExtensionFor('codemode', { userAgentDir: agentDir, workspacePath: null })
    ).toEqual(['codemode'])
  })
})
