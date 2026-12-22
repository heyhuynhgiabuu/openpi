import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { defineExtension, defineTool, MemoryStorage } from '@earendil-works/pi-durable'
import { obj } from '@earendil-works/pi-schema'
import type { ConversationViewPatch } from '../src/lib/ipc'
import {
  buildChildAgentChange,
  discoverSubagentPresets,
} from '../electron/pi/durable/subagentAgents'
import { openTestMultiHarness } from './helpers/openTestMultiHarness'

const dirs: string[] = []

function makeEnv(): { agentDir: string; workspace: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-subagents-'))
  dirs.push(root)
  const agentDir = path.join(root, 'agent')
  const workspace = path.join(root, 'workspace')
  mkdirSync(path.join(agentDir, 'agents'), { recursive: true })
  mkdirSync(path.join(workspace, '.pi', 'agents'), { recursive: true })
  return { agentDir, workspace }
}

const makeMeta = (conversationId: number, cwd: string) => ({
  sessionId: `durable-${conversationId}`,
  sessionName: null,
  cwd,
  model: null,
  thinkingLevel: null,
})

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('subagent preset discovery', () => {
  it('loads global presets, gates project presets on trust, and enforces read-only tool limits', () => {
    const { agentDir, workspace } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'agents', 'reviewer.md'),
      '---\nname: reviewer\ndescription: Global reviewer\nreadonly: true\ntools: [read, write, bash]\nmaxTurns: 4\n---\nAudit carefully.\n'
    )
    writeFileSync(
      path.join(workspace, '.pi', 'agents', 'reviewer.md'),
      '---\nname: reviewer\ndescription: Project reviewer\nreadonly: true\n---\nProject audit.\n'
    )

    const untrusted = discoverSubagentPresets({
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: false,
    })
    expect(untrusted).toHaveLength(1)
    expect(untrusted[0]?.description).toBe('Global reviewer')

    const trusted = discoverSubagentPresets({
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: true,
    })
    expect(trusted).toHaveLength(1)
    expect(trusted[0]?.description).toBe('Project reviewer')

    const subagentsExt = defineExtension({ name: 'openpi.subagents' })
    const readTool = defineTool({
      name: 'read',
      description: 'read',
      parameters: obj({}),
      execute: async () => ({}),
    })
    const writeTool = defineTool({
      name: 'write',
      description: 'write',
      parameters: obj({}),
      execute: async () => ({}),
    })
    const change = buildChildAgentChange(untrusted[0], {
      extensions: [subagentsExt],
      tools: [readTool, writeTool],
      callable: [readTool, writeTool],
    })
    expect(change.tools).toEqual([readTool])
    expect(change.maxTurns).toBe(4)
    expect(change.extensions).toEqual({ remove: [subagentsExt] })
  })
})

describe('native openpi.subagents durable extension', () => {
  it('runs a foreground subagent in a child conversation with preset tool restrictions', async () => {
    const { agentDir, workspace } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'agents', 'auditor.md'),
      '---\nname: auditor\nreadonly: true\n---\nOnly inspect files.\n'
    )

    let childContextJson = ''
    let parentFinalContextJson = ''
    const faux = fauxProvider()
    faux.setResponses([
      () =>
        fauxAssistantMessage(
          [fauxToolCall('subagent', { task: 'audit repo', preset: 'auditor' }, { id: 'c1' })],
          { stopReason: 'toolUse' as const }
        ),
      (context) => {
        childContextJson = JSON.stringify(context)
        return fauxAssistantMessage([fauxText('audit-report-clean')], {
          stopReason: 'stop' as const,
        })
      },
      (context) => {
        parentFinalContextJson = JSON.stringify(context)
        return fauxAssistantMessage([fauxText('all good')], { stopReason: 'stop' as const })
      },
    ])

    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      cwd: workspace,
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      isWorkspaceTrusted: () => true,
      codemode: false,
    })
    const seenPatches: ConversationViewPatch[] = []
    const stopView = await harness.subscribeView(
      conversationId,
      () => makeMeta(conversationId, workspace),
      (patch) => seenPatches.push(patch)
    )
    try {
      const result = await harness.prompt(conversationId, 'run auditor')
      expect(result.status).toBe('done')
      expect(childContextJson).toContain('Only inspect files.')
      expect(childContextJson).not.toContain('"name":"subagent"')
      expect(childContextJson).not.toContain('"name":"write"')
      expect(parentFinalContextJson).toContain('audit-report-clean')
      expect(seenPatches.length).toBeGreaterThanOrEqual(1)
      const snap = await harness.getConversationSnapshot(
        conversationId,
        makeMeta(conversationId, workspace)
      )
      expect(snap.subagents.length).toBeGreaterThanOrEqual(1)
    } finally {
      await stopView()
      await harness.close()
    }
  })

  it('spawns, rejects duplicate active spawn, messages, lists, and stops a background subagent', async () => {
    const { agentDir, workspace } = makeEnv()
    const faux = fauxProvider()
    let duplicateResultJson = ''
    let listRunningJson = ''
    let listStoppedJson = ''
    let parentStep = 0
    let childStep = 0
    const router = (context: unknown) => {
      const json = JSON.stringify(context)
      if (!json.includes('manage background worker')) {
        childStep += 1
        return fauxAssistantMessage([fauxText(`bg-done-${childStep}`)], { stopReason: 'stop' })
      }
      parentStep += 1
      const call = (name: string, args: Record<string, string>, id: string) =>
        fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: 'toolUse' })
      if (parentStep === 1) return call('tool_search', { query: 'subagent' }, 's0')
      if (parentStep === 2)
        return call('subagent_spawn', { name: 'bg-worker', task: 'initial' }, 's1')
      if (parentStep === 3) return call('subagent_spawn', { name: 'bg-worker', task: 'dup' }, 's2')
      if (parentStep === 4) {
        duplicateResultJson = json
        return call(
          'subagent_message',
          { name: 'bg-worker', message: 'follow-up', mode: 'followUp' },
          's3'
        )
      }
      if (parentStep === 5) return call('subagent_list', {}, 's4')
      if (parentStep === 6) {
        listRunningJson = json
        return call('subagent_stop', { name: 'bg-worker' }, 's5')
      }
      if (parentStep === 7) return call('subagent_list', {}, 's6')
      if (parentStep === 8) listStoppedJson = json
      return fauxAssistantMessage([fauxText('stopped')], { stopReason: 'stop' })
    }
    faux.setResponses(Array.from({ length: 16 }, () => router))

    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      cwd: workspace,
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      isWorkspaceTrusted: () => true,
      codemode: false,
    })
    try {
      const result = await harness.prompt(conversationId, 'manage background worker')
      expect(result.status).toBe('done')
      expect(duplicateResultJson).toContain('already running')
      expect(listRunningJson).toContain('\\"status\\":\\"running\\"')
      expect(listStoppedJson).toContain('\\"status\\":\\"stopped\\"')
      await harness.waitIdle()
      const snap = await harness.getConversationSnapshot(
        conversationId,
        makeMeta(conversationId, workspace)
      )
      expect(snap.status).toBe('idle')
      expect(snap.subagents.find((s) => s.name === 'bg-worker')).toBeUndefined()
    } finally {
      await harness.close()
    }
  })

  it('keeps harness idle for navigation while a background subagent anchor is parked', async () => {
    const { agentDir, workspace } = makeEnv()
    const faux = fauxProvider()
    faux.setResponses([
      () =>
        fauxAssistantMessage([fauxToolCall('tool_search', { query: 'subagent' }, { id: 'p0' })], {
          stopReason: 'toolUse' as const,
        }),
      () =>
        fauxAssistantMessage(
          [fauxToolCall('subagent_spawn', { name: 'parked-worker', task: 'ping' }, { id: 'p1' })],
          { stopReason: 'toolUse' as const }
        ),
      () => fauxAssistantMessage([fauxText('pong')], { stopReason: 'stop' as const }),
      () => fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' as const }),
      () => fauxAssistantMessage([fauxText('acknowledged')], { stopReason: 'stop' as const }),
    ])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      cwd: workspace,
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      isWorkspaceTrusted: () => true,
      codemode: false,
    })
    try {
      const result = await harness.prompt(conversationId, 'spawn parked worker')
      expect(result.status).toBe('done')
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await expect(
          Promise.race([
            harness.waitIdle(),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error('waitIdle hung')), 3000)
            }),
          ])
        ).resolves.toBeUndefined()
      } finally {
        if (timer) clearTimeout(timer)
      }
      const snap = await harness.getConversationSnapshot(
        conversationId,
        makeMeta(conversationId, workspace)
      )
      expect(snap.status).toBe('idle')
      expect(snap.subagents.find((s) => s.name === 'parked-worker')).toMatchObject({
        kind: 'openpi.subagent.anchor',
      })
    } finally {
      await harness.close()
    }
  })
})
