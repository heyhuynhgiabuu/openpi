// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SubagentModelsSection } from '../src/components/customizations/SubagentModelsSection'
import type { ModelInfo, PiSettings, SubagentPresetInfo } from '../src/lib/ipc'

afterEach(() => cleanup())

const MODELS: ModelInfo[] = [
  {
    id: 'claude-haiku-5-5',
    provider: 'anthropic',
    name: 'Claude Haiku 5.5',
    reasoning: true,
    contextWindow: 200000,
    thinkingLevels: ['off', 'low', 'high'],
  },
  {
    id: 'claude-opus-5-5',
    provider: 'anthropic',
    name: 'Claude Opus 5.5',
    reasoning: true,
    contextWindow: 200000,
    thinkingLevels: ['low', 'medium', 'high'],
  },
]

const PRESETS: SubagentPresetInfo[] = [
  {
    name: 'reviewer.v2',
    description: 'Dotted preset name',
    scope: 'global',
    readonly: true,
    hidden: false,
    proactive: false,
    frontmatterModels: [{ model: 'anthropic/claude-haiku-5-5', thinking: 'low' }],
    thinking: 'low',
  },
]

describe('SubagentModelsSection', () => {
  it('writes and clears dotted preset names directly without dot-path splitting', () => {
    const onSetPresetModel = vi.fn()
    const onClearPresetModel = vi.fn()
    const [local, setLocal] = createSignal<PiSettings>({
      subagents: {
        presetModels: {
          'reviewer.v2': {
            provider: 'anthropic',
            modelId: 'claude-opus-5-5',
            thinkingLevel: 'high',
          },
        },
      },
    })

    const { getByRole, getByTitle } = render(() => (
      <SubagentModelsSection
        scope="global"
        local={local()}
        globalSettings={local()}
        models={MODELS}
        presets={PRESETS}
        savedKey={null}
        onSetDefaultModel={vi.fn()}
        onClearDefaultModel={vi.fn()}
        onSetPresetModel={onSetPresetModel}
        onClearPresetModel={(key) => {
          onClearPresetModel(key)
          setLocal({})
        }}
      />
    ))

    const trigger = getByRole('button', { name: 'Model for subagent preset reviewer.v2' })
    expect(trigger.textContent).toContain('Claude Opus 5.5')

    fireEvent.click(trigger)
    flush()
    fireEvent.click(screen.getByRole('option', { name: /Inherit from parent/i }))
    flush()
    expect(onSetPresetModel).toHaveBeenCalledWith('reviewer.v2', 'inherit')

    fireEvent.click(getByTitle('Reset to frontmatter / default'))
    flush()
    expect(onClearPresetModel).toHaveBeenCalledWith('reviewer.v2')
    // Immediately falls back to frontmatter without stale effective bounce.
    expect(trigger.textContent).toContain('Claude Haiku 5.5')
  })

  it('does not bleed project overrides onto the Global tab', () => {
    const { getByRole, queryByText } = render(() => (
      <SubagentModelsSection
        scope="global"
        local={{}}
        globalSettings={{}}
        models={MODELS}
        presets={PRESETS}
        savedKey={null}
        onSetDefaultModel={vi.fn()}
        onClearDefaultModel={vi.fn()}
        onSetPresetModel={vi.fn()}
        onClearPresetModel={vi.fn()}
      />
    ))

    const trigger = getByRole('button', { name: 'Model for subagent preset reviewer.v2' })
    expect(trigger.textContent).toContain('Claude Haiku 5.5')
    expect(queryByText('Override')).toBeNull()
    expect(queryByText('Frontmatter')).toBeTruthy()
  })
})
