import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
import {
  AgentDoc,
  createRegistry,
  Harness,
  MemoryStorage,
  type ConversationId,
  type Registry,
  type Tx,
} from '@earendil-works/pi-durable'
import { createWorkspaceMcpController } from '../electron/pi/durable/mcpWiring'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { createMultiHarnessEnvironment } from '../electron/pi/durable/multiHarnessSetup'
import { createOrchestratorExtension } from '../electron/pi/durable/orchestrator'
import { OrchestratorDoc, type OrchestratorModelSpec } from '../electron/pi/durable/orchestratorDoc'
import { createSubagentsExtension } from '../electron/pi/durable/subagents'
import {
  createOpenPiToolSearchExtension,
  filterDeferredCandidates,
  TOOL_SEARCH_EXTENSION_NAME,
} from '../electron/pi/durable/toolSearch'

const FIXTURE_MCP = path.join(import.meta.dirname, 'fixtures', 'mcp-stdio-server.js')
const dirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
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

function makeFaux() {
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  return {
    faux,
    models,
    modelRef: { provider: faux.getModel().provider, modelId: faux.getModel().id },
  }
}

async function runSearchTurn(
  registry: Registry,
  query: string,
  configureTx?: (
    tx: Tx,
    convId: ConversationId,
    modelRef: { provider: string; modelId: string }
  ) => Promise<void>
): Promise<string> {
  const { faux, models, modelRef } = makeFaux()
  let resultText = ''
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('tool_search', { query }, { id: 'q1' })], {
      stopReason: 'toolUse',
    }),
    (ctx) => {
      resultText = JSON.stringify(ctx.messages.find((m) => m.role === 'toolResult') ?? {})
      return fauxAssistantMessage([fauxText('ok')], { stopReason: 'stop' })
    },
  ])
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT)
  try {
    const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: modelRef } })
    if (configureTx) {
      await harness.commit((tx) => configureTx(tx, conv.id, modelRef), BACKGROUND_CONTEXT)
    }
    const sub = await conv.submit({ type: 'input', content: `search ${query}` }, BACKGROUND_CONTEXT)
    await sub.wait(BACKGROUND_CONTEXT)
    return resultText
  } finally {
    await harness.close(BACKGROUND_CONTEXT)
  }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('filtered tool_search & deferred background subagent tools', () => {
  it('offers subagent and tool_search up front with 0 MCP servers and loads deferred tools on demand', async () => {
    const ws = makeTempDir('openpi-ts-zero-mcp-')
    const { faux, models, modelRef } = makeFaux()
    const contexts: TranscriptContext[] = []
    faux.setResponses([
      (ctx) => {
        contexts.push(ctx)
        return fauxAssistantMessage(
          [fauxToolCall('tool_search', { query: 'subagent' }, { id: 'ts1' })],
          { stopReason: 'toolUse' }
        )
      },
      (ctx) => {
        contexts.push(ctx)
        return fauxAssistantMessage(
          [fauxToolCall('tool_search', { query: 'browser navigate' }, { id: 'ts2' })],
          { stopReason: 'toolUse' }
        )
      },
      (ctx) => {
        contexts.push(ctx)
        return fauxAssistantMessage([fauxText('loaded')], { stopReason: 'stop' })
      },
    ])
    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      useLocalDaemon: false,
      codemode: false,
      policy: false,
      browserAgent: { getBridge: () => null },
    })
    try {
      const conv = await harness.createConversation({ cwd: ws, model: modelRef })
      await harness.prompt(conv.conversationId, 'check deferred tools', 'req-ts')
      await harness.waitIdle()
      const turn1 = offeredTools(contexts[0])
      const hidden = [
        'subagent_spawn',
        'subagent_message',
        'subagent_stop',
        'subagent_list',
        'browser_navigate_page',
        'exit_plan_mode',
        'enter_plan_mode',
      ]
      expect(turn1).toEqual(expect.arrayContaining(['subagent', 'tool_search']))
      expect(turn1.filter((name) => hidden.includes(name))).toEqual([])
      const turn2 = offeredTools(contexts[1])
      expect(turn2).toEqual(
        expect.arrayContaining([
          'subagent_spawn',
          'subagent_message',
          'subagent_stop',
          'subagent_list',
        ])
      )
      expect(offeredTools(contexts[2])).toContain('browser_navigate_page')
    } finally {
      await harness.close()
    }
  })

  it('does not install tool_search when tools: false', async () => {
    const env = createMultiHarnessEnvironment(
      {
        storage: new MemoryStorage(),
        models: createModels(),
        tools: false,
        useLocalDaemon: false,
        policy: false,
      },
      () => null,
      BACKGROUND_CONTEXT
    )
    await env.installCodingTools()
    await env.installDesktopTools()
    expect(
      env.registry
        .snapshot()
        .installed()
        .map((ext) => ext.name)
    ).not.toContain(TOOL_SEARCH_EXTENSION_NAME)
  })

  it('filters Orchestrator tools and modelTools.remove across normal, direct, plan, and execute modes', () => {
    const all = [
      { name: 'subagent_spawn' },
      { name: 'subagent_message' },
      { name: 'subagent_list' },
      { name: 'exit_plan_mode' },
      { name: 'enter_plan_mode' },
      { name: 'browser_navigate_page' },
    ]
    const specA: OrchestratorModelSpec = { provider: 'p', modelId: 'a', thinkingLevel: 'medium' }
    const specB: OrchestratorModelSpec = { provider: 'p', modelId: 'b', thinkingLevel: 'medium' }
    const names = (
      modelTools: Parameters<typeof filterDeferredCandidates>[1],
      orch: Parameters<typeof filterDeferredCandidates>[2]
    ) => filterDeferredCandidates(all, modelTools, orch).map((t) => t.name)
    const normal = ['subagent_spawn', 'subagent_message', 'subagent_list', 'browser_navigate_page']
    expect(names(undefined, undefined)).toEqual(normal)
    expect(
      names(undefined, { enabled: true, phase: 'plan', planner: specA, executor: specA })
    ).toEqual(normal)
    expect(
      names(undefined, { enabled: true, phase: 'plan', planner: specA, executor: specB })
    ).toEqual(['subagent_list', 'exit_plan_mode', 'browser_navigate_page'])
    expect(
      names(undefined, { enabled: true, phase: 'execute', planner: specA, executor: specB })
    ).toEqual([
      'subagent_spawn',
      'subagent_message',
      'subagent_list',
      'enter_plan_mode',
      'browser_navigate_page',
    ])
    expect(names(['read'], undefined)).toEqual([])
    expect(names({ remove: ['browser_navigate_page'] }, undefined)).toEqual(normal.slice(0, 3))
  })

  it('keeps filtered tool_search intact when MCP controller syncs an enabled server', async () => {
    const agentDir = makeTempDir('openpi-ts-mcp-agent-')
    const ws = makeTempDir('openpi-ts-mcp-ws-')
    writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          fixture: { type: 'stdio', command: process.execPath, args: [FIXTURE_MCP] },
        },
      })
    )
    const registry = createRegistry()
    registry.install(createOrchestratorExtension())
    registry.install(createOpenPiToolSearchExtension())
    const mcpController = createWorkspaceMcpController({
      registry,
      userAgentDir: agentDir,
      toolsEnabled: true,
      isTrusted: () => true,
      localWorkspaceOf: (cwd) => cwd ?? '',
      warnedUntrusted: new Set(),
      diagnostics: [],
    })
    try {
      await mcpController.sync(ws)
      const loadedText = await runSearchTurn(registry, 'plan', async (tx, convId) => {
        const doc = await tx.doc(AgentDoc, convId)
        doc.cwd = ws
        const orch = await tx.doc(OrchestratorDoc, convId)
        orch.enabled = false
      })
      expect(loadedText).toContain('No matching tools found')
      expect(loadedText).not.toContain('exit_plan_mode')
      expect(loadedText).not.toContain('enter_plan_mode')
    } finally {
      await mcpController.close()
    }
  })

  it('blocks subagent_spawn and subagent_message during split-Orchestrator plan mode end-to-end', async () => {
    const registry = createRegistry()
    registry.install(createSubagentsExtension())
    registry.install(createOrchestratorExtension())
    registry.install(createOpenPiToolSearchExtension())
    const resultText = await runSearchTurn(registry, 'subagent', async (tx, convId, modelRef) => {
      const orch = await tx.doc(OrchestratorDoc, convId)
      orch.enabled = true
      orch.phase = 'plan'
      orch.planner = { ...modelRef, thinkingLevel: 'medium' }
      orch.executor = {
        provider: modelRef.provider,
        modelId: 'executor-other',
        thinkingLevel: 'medium',
      }
    })
    expect(resultText).toContain('subagent_list')
    expect(resultText).toContain('subagent_stop')
    expect(resultText).not.toContain('subagent_spawn')
    expect(resultText).not.toContain('subagent_message')
  })
})
