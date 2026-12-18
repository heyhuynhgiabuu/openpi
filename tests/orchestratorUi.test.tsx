// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelPicker } from '../src/components/composer/ModelPicker'
import { OrchestratorSettingsSection } from '../src/components/customizations/OrchestratorSettingsSection'
import { ManageModelsModal } from '../src/components/providers/ManageModelsModal'
import { ProviderIcon } from '../src/components/ui/ProviderIcon'
import type { ModelInfo, OpenPiOrchestratorView } from '../src/lib/ipc'

afterEach(() => {
  cleanup()
})

const MODELS: ModelInfo[] = [
  {
    id: 'claude-opus-4-6',
    name: 'Claude Opus 4.6',
    provider: 'anthropic',
    reasoning: true,
    contextWindow: 200_000,
    thinkingLevels: ['off', 'low', 'medium', 'high', 'max'],
  },
  {
    id: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    provider: 'google',
    reasoning: true,
    contextWindow: 1_000_000,
    thinkingLevels: ['off', 'low', 'medium', 'high'],
  },
  {
    id: 'claude-sonnet-4-6',
    name: 'Claude Sonnet 4.6',
    provider: 'anthropic',
    reasoning: true,
    contextWindow: 200_000,
    thinkingLevels: ['off', 'low', 'medium', 'high'],
  },
]

describe('OrchestratorSettingsSection', () => {
  it('renders Planner/Executor pickers, Review Cadence, and cross-provider cache notice', () => {
    const onSetValue = vi.fn()
    const onClearValue = vi.fn()

    render(() => (
      <OrchestratorSettingsSection
        scope="global"
        local={{
          orchestrator: {
            planner: { provider: 'anthropic', modelId: 'claude-opus-4-6', thinkingLevel: 'high' },
            executor: { provider: 'google', modelId: 'gemini-2.5-flash', thinkingLevel: 'low' },
            reviewCadence: 30,
          },
        }}
        globalSettings={{}}
        models={MODELS}
        savedKey={null}
        onSetValue={onSetValue}
        onClearValue={onClearValue}
      />
    ))

    expect(screen.getByText('Orchestrator Settings')).toBeTruthy()
    expect(screen.getByText('Orchestrator Model')).toBeTruthy()
    expect(screen.getByText('Executor Model')).toBeTruthy()
    expect(screen.getByText('Review Cadence')).toBeTruthy()
    expect(screen.getByRole('note').textContent).toContain('different providers')

    const cadenceInput = screen.getByLabelText(
      'Orchestrator review cadence in turns'
    ) as HTMLInputElement
    expect(cadenceInput.value).toBe('30')
    fireEvent.input(cadenceInput, { target: { value: '15' } })
    flush()
    expect(onSetValue).toHaveBeenCalledWith('orchestrator.reviewCadence', 15)

    fireEvent.click(screen.getByLabelText('Reset orchestrator planner model'))
    flush()
    expect(onClearValue).toHaveBeenCalledWith('orchestrator.planner')
  })

  it('hides cross-provider notice when Planner and Executor share the same provider', () => {
    render(() => (
      <OrchestratorSettingsSection
        scope="global"
        local={{
          orchestrator: {
            planner: { provider: 'anthropic', modelId: 'claude-opus-4-6', thinkingLevel: 'high' },
            executor: { provider: 'anthropic', modelId: 'claude-sonnet-4-6', thinkingLevel: 'low' },
          },
        }}
        globalSettings={{}}
        models={MODELS}
        savedKey={null}
        onSetValue={() => undefined}
        onClearValue={() => undefined}
      />
    ))

    expect(screen.queryByRole('note')).toBeNull()
  })
})

describe('ModelPicker unified Orchestrator + Model + Thinking UI', () => {
  it('renders provider icons on single-row model items without Planner+Executor or override headers, and keeps submenu open across hover grace window', () => {
    const onSelectModel = vi.fn()
    const onThinkingLevel = vi.fn()
    const onSetOrchestrator = vi.fn()
    const onClose = vi.fn()
    const orch: OpenPiOrchestratorView = {
      enabled: true,
      phase: 'execute',
      planner: {
        provider: 'anthropic',
        modelId: 'claude-opus-4-6',
        thinkingLevel: 'high',
        name: 'Claude Opus 4.6',
      },
      executor: {
        provider: 'anthropic',
        modelId: 'claude-sonnet-4-6',
        thinkingLevel: 'low',
        name: 'Claude Sonnet 4.6',
      },
      reviewCadence: 25,
    }

    render(() => (
      <ModelPicker
        modelOpen={true}
        modelSearch=""
        currentModel={MODELS[2]}
        thinkingLevel="low"
        filteredModels={() => MODELS}
        allModels={MODELS}
        orchestrator={orch}
        onSetOrchestrator={onSetOrchestrator}
        onToggle={() => undefined}
        onSearchChange={() => undefined}
        onSelectModel={onSelectModel}
        onThinkingLevel={onThinkingLevel}
        onConnectProvider={() => undefined}
        onManageModels={() => undefined}
        onClose={onClose}
        wrapperRef={() => undefined}
      />
    ))

    // Trigger displays phase pill + active executor model + thinking level; Orchestrator row shows planner + thinking
    expect(screen.getByText('Executing')).toBeTruthy()
    expect(screen.getByText('Orchestrator')).toBeTruthy()
    expect(document.querySelector('.composer-orch-row-sub')?.textContent).toBe(
      'Claude Opus 4.6 High'
    )
    expect(screen.queryByText('Planner + Executor')).toBeNull()
    expect(screen.queryByText('Planner model override')).toBeNull()

    // Each plain model row has provider logo SVG + name + provider inside one `.composer-model-row-main`
    const plainRows = document.querySelectorAll('.composer-model-list .composer-model-row')
    expect(plainRows).toHaveLength(3)
    const firstRowMain = plainRows[0]?.querySelector('.composer-model-row-main')
    expect(firstRowMain?.querySelector('.composer-provider-icon svg')).toBeTruthy()
    expect(firstRowMain?.querySelector('.composer-drop-name')?.textContent).toBe('Claude Opus 4.6')
    expect(firstRowMain?.querySelector('.composer-drop-provider')?.textContent).toBe('anthropic')

    // Hover Orchestrator row, leave across gap, and re-enter submenu within grace window
    const orchRow = screen.getByText('Orchestrator').closest('.composer-orch-row-wrap')
    expect(orchRow).toBeTruthy()
    if (orchRow) {
      fireEvent.mouseEnter(orchRow)
      flush()
      fireEvent.mouseLeave(orchRow)
      flush()
    }
    const submenu = document.querySelector('.composer-orch-submenu')
    expect(submenu).toBeTruthy()
    if (submenu) {
      fireEvent.mouseEnter(submenu)
      flush()
    }

    // Filter orchestrator submenu models via inline search input
    const orchFilter = screen.getByLabelText('Filter orchestrator models') as HTMLInputElement
    fireEvent.input(orchFilter, { target: { value: 'gemini' } })
    flush()
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      expect.stringContaining('Gemini 2.5 Flash'),
    ])
    fireEvent.input(orchFilter, { target: { value: 'no-such-model' } })
    flush()
    expect(screen.getByText('No models match')).toBeTruthy()
    fireEvent.input(orchFilter, { target: { value: '' } })
    flush()

    // Hover Claude Opus in submenu and pick Max thinking level
    const menuItems = screen.getAllByRole('menuitem')
    const opusItem = menuItems.find((el) => el.textContent?.includes('Claude Opus 4.6'))
    expect(opusItem).toBeTruthy()
    if (opusItem) {
      fireEvent.mouseEnter(opusItem)
      flush()
    }
    fireEvent.click(screen.getByRole('menuitem', { name: 'Max' }))
    flush()
    expect(onSetOrchestrator).toHaveBeenCalledWith({
      enabled: true,
      planner: {
        provider: 'anthropic',
        modelId: 'claude-opus-4-6',
        thinkingLevel: 'max',
      },
    })

    // Hovering a plain model row opens thinking flyout and selects model + thinking atomically
    const geminiRow = plainRows[1]
    expect(geminiRow).toBeTruthy()
    if (geminiRow) {
      fireEvent.mouseEnter(geminiRow)
      flush()
    }
    fireEvent.click(screen.getByRole('menuitem', { name: 'High' }))
    flush()
    expect(onSelectModel).toHaveBeenCalledWith(MODELS[1], 'high')
  })

  it('shows Orchestrator badge in plan phase, renders brand-colored provider SVGs, and hides shown count in ManageModelsModal', () => {
    const planOrch: OpenPiOrchestratorView = {
      enabled: true,
      phase: 'plan',
      planner: {
        provider: 'anthropic',
        modelId: 'claude-opus-4-6',
        thinkingLevel: 'high',
        name: 'Claude Opus 4.6',
      },
      executor: {
        provider: 'anthropic',
        modelId: 'claude-sonnet-4-6',
        thinkingLevel: 'low',
        name: 'Claude Sonnet 4.6',
      },
      reviewCadence: 25,
    }
    const { container } = render(() => (
      <div>
        <ModelPicker
          modelOpen={false}
          modelSearch=""
          currentModel={MODELS[0]}
          thinkingLevel="high"
          filteredModels={() => MODELS}
          allModels={MODELS}
          orchestrator={planOrch}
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
        <ProviderIcon provider="anthropic" />
        <ProviderIcon provider="google" />
        <ProviderIcon provider="openai" />
        <ManageModelsModal
          models={MODELS}
          hiddenModels={new Set()}
          onToggle={() => undefined}
          onClose={() => undefined}
          onConnectProvider={() => undefined}
        />
      </div>
    ))

    expect(container.querySelector('.composer-orch-phase-pill')?.textContent).toBe('Orchestrator')
    expect(container.querySelector('[data-provider="anthropic"] g')?.getAttribute('stroke')).toBe(
      '#D97757'
    )
    expect(container.querySelector('[data-provider="google"] path')?.getAttribute('fill')).toMatch(
      /^url\(#openpi-gemini-/
    )
    expect(container.querySelector('[data-provider="openai"] g')?.getAttribute('stroke')).toBe(
      '#10A37F'
    )
    expect(container.textContent).not.toContain('shown')
    expect(container.querySelector('.mm-provider-meta')).toBeNull()
  })
})
