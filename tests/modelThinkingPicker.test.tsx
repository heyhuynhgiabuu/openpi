// @vitest-environment jsdom
import { fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { ModelThinkingPicker } from '../src/components/ui/ModelThinkingPicker'
import type { ModelInfo } from '../src/lib/ipc'

const MODELS: ModelInfo[] = [
  {
    id: 'claude-opus-5-5',
    provider: 'anthropic',
    name: 'Claude Opus 5.5',
    reasoning: true,
    contextWindow: 200000,
    thinkingLevels: ['off', 'low', 'medium', 'high', 'max'],
  },
  {
    id: 'gemini-4-neon',
    provider: 'google',
    name: 'Gemini 4 Neon',
    reasoning: true,
    contextWindow: 1000000,
    thinkingLevels: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'plain-fast',
    provider: 'local',
    name: 'Plain Fast',
    reasoning: false,
    contextWindow: 128000,
  },
]

describe('ModelThinkingPicker', () => {
  it('opens thinking submenu on hover and emits model + thinking level', () => {
    const onChange = vi.fn()
    const { getByRole, getByText } = render(() => (
      <ModelThinkingPicker
        value={{ provider: 'anthropic', modelId: 'claude-opus-5-5', thinkingLevel: 'medium' }}
        models={MODELS}
        allowInherit
        ariaLabel="Pick model"
        onChange={onChange}
      />
    ))

    const trigger = getByRole('button', { name: 'Pick model' })
    expect(trigger.textContent).toContain('Claude Opus 5.5')
    expect(trigger.textContent).toContain('Medium')

    fireEvent.click(trigger)
    flush()
    const neonOption = getByRole('option', { name: /Gemini 4 Neon/i })
    fireEvent.mouseEnter(neonOption)
    flush()
    expect(getByText('Extra High')).toBeTruthy()

    fireEvent.click(getByRole('menuitemradio', { name: 'Extra High' }))
    flush()
    expect(onChange).toHaveBeenCalledWith({
      provider: 'google',
      modelId: 'gemini-4-neon',
      thinkingLevel: 'xhigh',
    })
  })

  it('supports Inherit from parent and closes on Escape', () => {
    const onChange = vi.fn()
    const { getByRole, queryByRole } = render(() => (
      <ModelThinkingPicker
        value="inherit"
        models={MODELS}
        allowInherit
        ariaLabel="Subagent model"
        onChange={onChange}
      />
    ))

    const trigger = getByRole('button', { name: 'Subagent model' })
    expect(trigger.textContent).toContain('Inherit from parent')
    fireEvent.click(trigger)
    flush()
    expect(queryByRole('dialog')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    flush()
    expect(queryByRole('dialog')).toBeNull()

    fireEvent.click(trigger)
    flush()
    fireEvent.click(getByRole('option', { name: /Plain Fast/i }))
    flush()
    expect(onChange).toHaveBeenCalledWith({
      provider: 'local',
      modelId: 'plain-fast',
      thinkingLevel: 'off',
    })
  })
})
