// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelPicker } from '../src/components/composer/ModelPicker'
import type { ModelInfo, OpenPiOrchestratorView } from '../src/lib/ipc'

const MODELS: ModelInfo[] = [
  {
    id: 'claude-opus-5-5',
    name: 'Claude Opus 5.5',
    provider: 'anthropic',
    reasoning: true,
    contextWindow: 200_000,
    thinkingLevels: ['off', 'low', 'medium', 'high'],
  },
  {
    id: 'gemini-4-neon',
    name: 'Gemini 4 Neon',
    provider: 'google',
    reasoning: true,
    contextWindow: 1_000_000,
    thinkingLevels: ['low', 'high'],
  },
]

const ORCH: OpenPiOrchestratorView = {
  enabled: false,
  phase: 'plan',
  direct: false,
  planner: {
    provider: 'anthropic',
    modelId: 'claude-opus-5-5',
    thinkingLevel: 'medium',
    name: 'Claude Opus 5.5',
  },
  executor: {
    provider: 'google',
    modelId: 'gemini-4-neon',
    thinkingLevel: 'low',
    name: 'Gemini 4 Neon',
  },
  reviewCadence: 1,
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function stubCompactMatchMedia() {
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    media: '(max-width: 768px), (hover: none)',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

describe('Orchestrator compact disclosure controls', () => {
  it('suppresses hover auto-open and toggles planner/thinking overrides explicitly', () => {
    stubCompactMatchMedia()
    const onSetOrchestrator = vi.fn()
    const onClose = vi.fn()

    render(() => (
      <ModelPicker
        modelOpen
        modelSearch=""
        currentModel={MODELS[0]}
        thinkingLevel="medium"
        filteredModels={() => MODELS}
        allModels={MODELS}
        orchestrator={ORCH}
        onSetOrchestrator={onSetOrchestrator}
        onToggle={() => undefined}
        onSearchChange={() => undefined}
        onSelectModel={() => undefined}
        onThinkingLevel={() => undefined}
        onConnectProvider={() => undefined}
        onManageModels={() => undefined}
        onClose={onClose}
        wrapperRef={() => undefined}
      />
    ))

    const orchRow = screen.getByRole('button', { name: 'Orchestrator' })
    fireEvent.mouseEnter(orchRow.closest('.composer-orch-row-wrap') ?? orchRow)
    flush()
    expect(screen.queryByRole('menu', { name: 'Orchestrator models' })).toBeNull()

    const expandPlanner = screen.getByRole('button', { name: 'Choose orchestrator planner model' })
    fireEvent.click(expandPlanner)
    flush()
    const submenu = screen.getByRole('menu', { name: 'Orchestrator models' })
    expect(submenu).toBeTruthy()

    const neonItem = screen.getByRole('menuitem', { name: /Gemini 4 Neon/i })
    fireEvent.mouseEnter(neonItem)
    flush()
    expect(screen.queryByRole('menu', { name: 'Orchestrator thinking level' })).toBeNull()

    const neonExpand = screen.getByRole('button', { name: 'Thinking levels for Gemini 4 Neon' })
    fireEvent.click(neonExpand)
    flush()
    const thinkingMenu = screen.getByRole('menu', { name: 'Orchestrator thinking level' })
    expect(thinkingMenu).toBeTruthy()

    const firstThinkBtn = thinkingMenu.querySelectorAll<HTMLButtonElement>('button')[0]
    firstThinkBtn.focus()
    fireEvent.keyDown(firstThinkBtn, { key: 'Escape' })
    flush()
    expect(document.activeElement).toBe(neonExpand)

    fireEvent.click(neonExpand)
    flush()
    const reopened = screen.getByRole('menu', { name: 'Orchestrator thinking level' })
    fireEvent.click(reopened.querySelectorAll<HTMLButtonElement>('button')[1])
    expect(onSetOrchestrator).toHaveBeenCalledWith({
      enabled: true,
      planner: { provider: 'google', modelId: 'gemini-4-neon', thinkingLevel: 'high' },
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the compact submenu open across plain model list hover, focus, and mouseLeave', () => {
    vi.useFakeTimers()
    try {
      stubCompactMatchMedia()
      render(() => (
        <ModelPicker
          modelOpen
          modelSearch=""
          currentModel={MODELS[0]}
          thinkingLevel="medium"
          filteredModels={() => MODELS}
          allModels={MODELS}
          orchestrator={ORCH}
          onSetOrchestrator={vi.fn()}
          onToggle={() => undefined}
          onSearchChange={() => undefined}
          onSelectModel={() => undefined}
          onThinkingLevel={() => undefined}
          onConnectProvider={() => undefined}
          onManageModels={() => undefined}
          onClose={vi.fn()}
          wrapperRef={() => undefined}
        />
      ))
      fireEvent.click(screen.getByRole('button', { name: 'Choose orchestrator planner model' }))
      flush()
      const list = document.querySelector('.composer-model-list')
      const plainRow = list?.querySelector<HTMLButtonElement>('.composer-model-row')
      expect(plainRow).toBeTruthy()
      if (plainRow) {
        fireEvent.mouseEnter(plainRow)
        fireEvent.focus(plainRow)
      }
      if (list) fireEvent.mouseLeave(list)
      vi.advanceTimersByTime(250)
      flush()
      expect(screen.getByRole('menu', { name: 'Orchestrator models' })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('enables orchestrator with defaults on row click and keeps ArrowRight keyboard access', () => {
    stubCompactMatchMedia()
    const onSetOrchestrator = vi.fn()
    const onClose = vi.fn()

    render(() => (
      <ModelPicker
        modelOpen
        modelSearch=""
        currentModel={MODELS[0]}
        thinkingLevel="medium"
        filteredModels={() => MODELS}
        allModels={MODELS}
        orchestrator={ORCH}
        onSetOrchestrator={onSetOrchestrator}
        onToggle={() => undefined}
        onSearchChange={() => undefined}
        onSelectModel={() => undefined}
        onThinkingLevel={() => undefined}
        onConnectProvider={() => undefined}
        onManageModels={() => undefined}
        onClose={onClose}
        wrapperRef={() => undefined}
      />
    ))

    const orchRow = screen.getByRole('button', { name: 'Orchestrator' })
    fireEvent.keyDown(orchRow, { key: 'ArrowRight' })
    flush()
    expect(screen.getByRole('menu', { name: 'Orchestrator models' })).toBeTruthy()

    fireEvent.click(orchRow)
    expect(onSetOrchestrator).toHaveBeenCalledWith({ enabled: true })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
