import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { normalizeOrchestratorSettings } from '../electron/services/settingsSchemas'
import { createOpenPiSettingsStore } from '../electron/services/settingsStore'

const dirs: string[] = []

function makeEnv(): { agentDir: string; cwd: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-orch-life-'))
  dirs.push(root)
  const agentDir = path.join(root, 'agent')
  const cwd = path.join(root, 'workspace')
  mkdirSync(path.join(agentDir, 'agents'), { recursive: true })
  mkdirSync(cwd, { recursive: true })
  return { agentDir, cwd }
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop()
    if (d) rmSync(d, { recursive: true, force: true })
  }
})

function setupModels() {
  const models = createModels()
  const faux = fauxProvider({
    provider: 'faux',
    models: [
      { id: 'planner-model', name: 'Planner Pro', reasoning: true },
      { id: 'executor-model', name: 'Executor Fast', reasoning: true },
      { id: 'plain-model', name: 'Plain Model', reasoning: false },
    ],
  })
  models.setProvider(faux.provider)
  return { models, faux }
}

function viewMeta(id: number, cwd: string) {
  return { sessionId: `durable-${id}`, sessionName: null, cwd, model: null, thinkingLevel: null }
}

describe('openpi.orchestrator safety nets, isolation, fork & settings', () => {
  it('resets execute -> plan on next prompt when a prior run failed with model_error (no afterRun)', async () => {
    const { cwd } = makeEnv()
    const storage = new MemoryStorage()
    const { models, faux } = setupModels()
    const seenModels: string[] = []

    const harness = await openMultiDurableHarness({
      storage,
      models,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      subagents: false,
      policy: false,
    })

    try {
      const created = await harness.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'planner-model' },
      })
      const id = created.conversationId
      await harness.setOrchestrator(id, {
        enabled: true,
        planner: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'high' },
        executor: { provider: 'faux', modelId: 'executor-model', thinkingLevel: 'low' },
      })

      faux.setResponses([
        (_ctx, _opts, _state, model) => {
          seenModels.push(model.id)
          return fauxAssistantMessage(
            [fauxToolCall('exit_plan_mode', { plan: 'Fail on executor' })],
            { stopReason: 'toolUse' }
          )
        },
        (_ctx, _opts, _state, model) => {
          seenModels.push(model.id)
          return fauxAssistantMessage([], {
            stopReason: 'error',
            errorMessage: 'HTTP 400 Bad Request',
          })
        },
      ])

      const failed = await harness.prompt(id, 'First attempt')
      expect(failed.status).toBe('unanswered')

      // Executor failed without firing afterRun, so stored phase is still execute until idle-submit reset
      const stuckView = await harness.getConversationSnapshot(id, viewMeta(id, cwd))
      expect(stuckView.orchestrator?.phase).toBe('execute')

      // Next user prompt triggers idle-submit safety net BEFORE admitting -> runs on Planner
      faux.setResponses([
        (_ctx, _opts, _state, model) => {
          seenModels.push(model.id)
          return fauxAssistantMessage([fauxText('Recovered on planner.')])
        },
      ])
      const recovered = await harness.prompt(id, 'Retry now')
      expect(recovered.status).toBe('done')
      expect(seenModels).toEqual(['planner-model', 'executor-model', 'planner-model'])
    } finally {
      await harness.close()
    }
  })

  it('survives reloadMcp without wiping Orchestrator and excludes openpi.orchestrator from child subagents', async () => {
    const { agentDir, cwd } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'agents', 'scout.md'),
      '---\nname: scout\ndescription: Readonly explorer\nreadonly: true\n---\nExplore only.\n'
    )
    const storage = new MemoryStorage()
    const { models, faux } = setupModels()
    const childToolNames: string[] = []

    const harness = await openMultiDurableHarness({
      storage,
      models,
      userAgentDir: agentDir,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      policy: false,
    })

    try {
      const created = await harness.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'planner-model' },
      })
      const id = created.conversationId
      await harness.setOrchestrator(id, {
        enabled: true,
        planner: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'high' },
        executor: { provider: 'faux', modelId: 'executor-model', thinkingLevel: 'low' },
      })

      await harness.reloadMcp()

      faux.setResponses([
        () =>
          fauxAssistantMessage(
            [fauxToolCall('subagent', { preset: 'scout', task: 'Inspect repo' })],
            { stopReason: 'toolUse' }
          ),
        (ctx) => {
          for (const msg of ctx.messages) {
            if (msg.role === 'system') {
              for (const added of msg.toolsAdded ?? []) childToolNames.push(added.name)
            }
          }
          return fauxAssistantMessage([fauxText('Scout report ready.')])
        },
        () => fauxAssistantMessage([fauxText('Planner finished using scout.')]),
      ])

      const result = await harness.prompt(id, 'Run scout')
      expect(result.status).toBe('done')
      expect(childToolNames).not.toContain('exit_plan_mode')
      expect(childToolNames).not.toContain('enter_plan_mode')

      const view = await harness.getConversationSnapshot(id, viewMeta(id, cwd))
      expect(view.orchestrator?.enabled).toBe(true)
    } finally {
      await harness.close()
    }
  })

  it('resets fork to plan phase and disables Orchestrator atomically on plain model change', async () => {
    const { cwd } = makeEnv()
    const storage = new MemoryStorage()
    const { models, faux } = setupModels()

    const harness = await openMultiDurableHarness({
      storage,
      models,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      subagents: false,
      policy: false,
    })

    try {
      const created = await harness.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'planner-model' },
      })
      const id = created.conversationId
      await harness.setOrchestrator(id, {
        enabled: true,
        planner: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'high' },
        executor: { provider: 'faux', modelId: 'executor-model', thinkingLevel: 'low' },
      })

      // Leave conversation stuck in execute phase via model_error so fork happens while in execute
      faux.setResponses([
        () =>
          fauxAssistantMessage([fauxToolCall('exit_plan_mode', { plan: 'Step 1' })], {
            stopReason: 'toolUse',
          }),
        () =>
          fauxAssistantMessage([], {
            stopReason: 'error',
            errorMessage: 'HTTP 400 Bad Request',
          }),
      ])
      await harness.prompt(id, 'Start')

      const forkedId = await harness.fork(id, undefined, {
        sessionId: `durable-${id}`,
        cwd,
        startedAt: new Date().toISOString(),
      })
      const forkedView = await harness.getConversationSnapshot(forkedId, viewMeta(forkedId, cwd))
      expect(forkedView.orchestrator?.enabled).toBe(true)
      expect(forkedView.orchestrator?.phase).toBe('plan')
      expect(forkedView.model?.modelId).toBe('planner-model')

      // Selecting a plain model atomically disables Orchestrator on the original conversation
      await harness.disableOrchestratorAndConfigure(id, {
        model: { provider: 'faux', modelId: 'plain-model' },
        thinkingLevel: 'off',
      })
      const disabledView = await harness.getConversationSnapshot(id, viewMeta(id, cwd))
      expect(disabledView.orchestrator).toBeUndefined()
      expect(disabledView.model?.modelId).toBe('plain-model')
    } finally {
      await harness.close()
    }
  })

  it('normalizes orchestrator settings independently and enforces trust boundary on project scope', () => {
    const { agentDir, cwd } = makeEnv()
    expect(
      normalizeOrchestratorSettings({
        planner: { provider: 'anthropic', modelId: 'claude-opus', thinkingLevel: 'high' },
        executor: { provider: '', modelId: 'bad' },
        reviewCadence: 40,
      })
    ).toEqual({
      planner: { provider: 'anthropic', modelId: 'claude-opus', thinkingLevel: 'high' },
      reviewCadence: 40,
    })
    expect(normalizeOrchestratorSettings({ reviewCadence: 999 })).toBeUndefined()

    const store = createOpenPiSettingsStore({ agentDir, cwd, projectTrusted: true })
    store.saveSettings('global', {
      orchestrator: {
        planner: { provider: 'anthropic', modelId: 'opus', thinkingLevel: 'xhigh' },
        executor: { provider: 'anthropic', modelId: 'sonnet', thinkingLevel: 'low' },
        reviewCadence: 20,
      },
    })
    store.saveSettings('project', {
      orchestrator: { reviewCadence: 10 },
    })
    expect(store.getOrchestratorSettings()).toEqual({
      planner: { provider: 'anthropic', modelId: 'opus', thinkingLevel: 'xhigh' },
      executor: { provider: 'anthropic', modelId: 'sonnet', thinkingLevel: 'low' },
      reviewCadence: 10,
    })
    const untrusted = createOpenPiSettingsStore({ agentDir, cwd, projectTrusted: false })
    expect(untrusted.getOrchestratorSettings().reviewCadence).toBe(20)
  })
})
