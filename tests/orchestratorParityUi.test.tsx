// @vitest-environment jsdom
import { cleanup, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it } from 'vitest'
import { ModelPicker } from '../src/components/composer/ModelPicker'
import { extractCommand } from '../src/components/conversation/toolCardHelpers'
import { OrchestratorSettingsSection } from '../src/components/customizations/OrchestratorSettingsSection'
import type { ModelInfo, OpenPiOrchestratorView } from '../src/lib/ipc'
import { labelForTool } from '../src/lib/sessionView'

afterEach(() => cleanup())

const MODELS: ModelInfo[] = [
  {
    id: 'claude-opus-4-6',
    name: 'Claude Opus 4.6',
    provider: 'anthropic',
    reasoning: true,
    contextWindow: 200_000,
    thinkingLevels: ['off', 'low', 'medium', 'high', 'max'],
  },
]

describe('Orchestrator Antigravity UI parity', () => {
  it('shows direct-passthrough notice when Planner and Executor match in model and thinking level', () => {
    render(() => (
      <OrchestratorSettingsSection
        scope="global"
        local={{
          orchestrator: {
            planner: { provider: 'anthropic', modelId: 'claude-opus-4-6', thinkingLevel: 'high' },
            executor: { provider: 'anthropic', modelId: 'claude-opus-4-6', thinkingLevel: 'high' },
          },
        }}
        globalSettings={{}}
        models={MODELS}
        savedKey={null}
        onSetValue={() => undefined}
        onClearValue={() => undefined}
      />
    ))
    expect(screen.getByRole('note').textContent).toContain('same model and thinking level')
    cleanup()

    // Unset executor ("Same as planner" -> defaults to 'low') also matches a 'low' planner
    render(() => (
      <OrchestratorSettingsSection
        scope="global"
        local={{
          orchestrator: {
            planner: { provider: 'anthropic', modelId: 'claude-opus-4-6', thinkingLevel: 'low' },
          },
        }}
        globalSettings={{}}
        models={MODELS}
        savedKey={null}
        onSetValue={() => undefined}
        onClearValue={() => undefined}
      />
    ))
    expect(screen.getByRole('note').textContent).toContain('same model and thinking level')
  })

  it('keeps Orchestrator pill (not Executing) when orchestrator.direct is true and formats tool labels', () => {
    const directOrch: OpenPiOrchestratorView = {
      enabled: true,
      phase: 'execute',
      direct: true,
      planner: {
        provider: 'anthropic',
        modelId: 'claude-opus-4-6',
        thinkingLevel: 'medium',
        name: 'Claude Opus 4.6',
      },
      executor: {
        provider: 'anthropic',
        modelId: 'claude-opus-4-6',
        thinkingLevel: 'medium',
        name: 'Claude Opus 4.6',
      },
      reviewCadence: 25,
    }
    const { container } = render(() => (
      <ModelPicker
        modelOpen={false}
        modelSearch=""
        currentModel={MODELS[0]}
        thinkingLevel="medium"
        filteredModels={() => MODELS}
        allModels={MODELS}
        orchestrator={directOrch}
        onSetOrchestrator={() => undefined}
        onToggle={() => undefined}
        onSearchChange={() => undefined}
        onSelectModel={() => undefined}
        onThinkingLevel={() => undefined}
        onConnectProvider={() => undefined}
        onManageModels={() => undefined}
        onClose={() => undefined}
        wrapperRef={() => undefined}
      />
    ))

    const pill = container.querySelector('.composer-orch-phase-pill')
    expect(pill?.textContent).toBe('Orchestrator')
    expect(pill?.getAttribute('data-phase')).toBe('plan')

    expect(labelForTool('exit_plan_mode')).toBe('Plan')
    expect(labelForTool('enter_plan_mode')).toBe('Review')
    expect(
      extractCommand({
        toolCallId: '1',
        toolName: 'exit_plan_mode',
        args: { plan: 'Step 1' },
        output: '',
        isError: false,
        streaming: false,
      })
    ).toBe('Hand off to Executor')
    expect(
      extractCommand({
        toolCallId: '2',
        toolName: 'enter_plan_mode',
        args: { summary: 'Failed twice', reason: 'verification failed twice' },
        output: '',
        isError: false,
        streaming: false,
      })
    ).toBe('verification failed twice')
  })
})
