import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { obj } from '@earendil-works/pi-schema'
import { openDurableHarness } from '../electron/pi/durable/harness'
import {
  buildChildAgentChange,
  discoverSubagentPresets,
} from '../electron/pi/durable/subagentAgents'
import type { TaskGraph } from '../electron/pi/durable/types'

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
      // Parent turn 1: invoke foreground subagent with read-only preset
      () =>
        fauxAssistantMessage(
          [fauxToolCall('subagent', { task: 'audit repo', preset: 'auditor' }, { id: 'c1' })],
          { stopReason: 'toolUse' as const }
        ),
      // Child turn 1: answer directly
      (context) => {
        childContextJson = JSON.stringify(context)
        return fauxAssistantMessage([fauxText('audit-report-clean')], {
          stopReason: 'stop' as const,
        })
      },
      // Parent turn 2: summarize child answer
      (context) => {
        parentFinalContextJson = JSON.stringify(context)
        return fauxAssistantMessage([fauxText('all good')], { stopReason: 'stop' as const })
      },
    ])

    const harness = await openDurableHarness({
      backend: 'memory',
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: true,
      codemode: false,
    })
    const seenGraphs: TaskGraph[] = []
    const unsubGraph = harness.watchTaskGraph((graph) => seenGraphs.push(graph))
    try {
      const result = await harness.prompt('run auditor')
      expect(result.status).toBe('done')
      expect(childContextJson).toContain('Only inspect files.')
      expect(childContextJson).not.toContain('"name":"subagent"')
      expect(childContextJson).not.toContain('"name":"write"')
      expect(parentFinalContextJson).toContain('audit-report-clean')
      expect(seenGraphs.length).toBeGreaterThanOrEqual(1)
    } finally {
      unsubGraph()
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
        return fauxAssistantMessage([fauxText(`bg-done-${childStep}`)], {
          stopReason: 'stop' as const,
        })
      }
      parentStep += 1
      if (parentStep === 1) {
        return fauxAssistantMessage(
          [fauxToolCall('tool_search', { query: 'subagent' }, { id: 's0' })],
          { stopReason: 'toolUse' as const }
        )
      }
      if (parentStep === 2) {
        return fauxAssistantMessage(
          [fauxToolCall('subagent_spawn', { name: 'bg-worker', task: 'initial' }, { id: 's1' })],
          { stopReason: 'toolUse' as const }
        )
      }
      if (parentStep === 3) {
        return fauxAssistantMessage(
          [fauxToolCall('subagent_spawn', { name: 'bg-worker', task: 'dup' }, { id: 's2' })],
          { stopReason: 'toolUse' as const }
        )
      }
      if (parentStep === 4) {
        duplicateResultJson = json
        return fauxAssistantMessage(
          [
            fauxToolCall(
              'subagent_message',
              { name: 'bg-worker', message: 'follow-up', mode: 'followUp' },
              { id: 's3' }
            ),
          ],
          { stopReason: 'toolUse' as const }
        )
      }
      if (parentStep === 5) {
        return fauxAssistantMessage([fauxToolCall('subagent_list', {}, { id: 's4' })], {
          stopReason: 'toolUse' as const,
        })
      }
      if (parentStep === 6) {
        listRunningJson = json
        return fauxAssistantMessage(
          [fauxToolCall('subagent_stop', { name: 'bg-worker' }, { id: 's5' })],
          { stopReason: 'toolUse' as const }
        )
      }
      if (parentStep === 7) {
        return fauxAssistantMessage([fauxToolCall('subagent_list', {}, { id: 's6' })], {
          stopReason: 'toolUse' as const,
        })
      }
      if (parentStep === 8) listStoppedJson = json
      return fauxAssistantMessage([fauxText('stopped')], { stopReason: 'stop' as const })
    }
    faux.setResponses(Array.from({ length: 16 }, () => router))

    const harness = await openDurableHarness({
      backend: 'memory',
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: true,
      codemode: false,
    })
    try {
      const result = await harness.prompt('manage background worker')
      expect(result.status).toBe('done')
      expect(duplicateResultJson).toContain('already running')
      expect(listRunningJson).toContain('\\"status\\":\\"running\\"')
      expect(listStoppedJson).toContain('\\"status\\":\\"stopped\\"')
      await harness.waitIdle()
      expect(await harness.busy()).toBeUndefined()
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
    const harness = await openDurableHarness({
      backend: 'memory',
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: true,
      codemode: false,
    })
    try {
      const result = await harness.prompt('spawn parked worker')
      expect(result.status).toBe('done')
      await harness.waitIdle()
      expect(await harness.busy()).toBeUndefined()
    } finally {
      await harness.close()
    }
  })
})
