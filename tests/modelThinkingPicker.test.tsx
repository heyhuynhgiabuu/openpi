// @vitest-environment jsdom
import { Dialog as KDialog } from '@kobalte/core/dialog'
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ThinkingPicker } from '../src/components/composer/ThinkingPicker'
import { ModelThinkingPicker } from '../src/components/ui/ModelThinkingPicker'
import type { ModelInfo } from '../src/lib/ipc'

afterEach(() => cleanup())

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
    const { getByRole } = render(() => (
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
    const neonOption = screen.getByRole('option', { name: /Gemini 4 Neon/i })
    fireEvent.mouseEnter(neonOption)
    flush()
    expect(screen.getByText('Extra High')).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Extra High' }))
    flush()
    expect(onChange).toHaveBeenCalledWith({
      provider: 'google',
      modelId: 'gemini-4-neon',
      thinkingLevel: 'xhigh',
    })
  })

  it('supports Inherit from parent and closes on Escape', () => {
    const onChange = vi.fn()
    const { getByRole } = render(() => (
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
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByRole('dialog')).toBeTruthy()

    fireEvent.keyDown(document, { key: 'Escape' })
    flush()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(trigger)
    flush()
    fireEvent.click(screen.getByRole('option', { name: /Plain Fast/i }))
    flush()
    expect(onChange).toHaveBeenCalledWith({
      provider: 'local',
      modelId: 'plain-fast',
      thinkingLevel: 'off',
    })
  })

  it('renders capitalized labels in ThinkingPicker while emitting raw thinking levels', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const { getAllByRole, getByText } = render(() => (
      <ThinkingPicker
        thinkingOpen={true}
        thinkingLevel="medium"
        thinkingLevels={['low', 'medium', 'high', 'xhigh', 'max']}
        onToggle={vi.fn()}
        onSelect={onSelect}
        onClose={onClose}
        wrapperRef={vi.fn()}
      />
    ))
    expect(getAllByRole('button', { name: 'Medium' })).toHaveLength(2)
    expect(getByText('Low')).toBeTruthy()
    expect(getByText('Extra High')).toBeTruthy()
    fireEvent.click(getByText('Extra High'))
    flush()
    expect(onSelect).toHaveBeenCalledWith('xhigh')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('works inside a modal Kobalte Dialog without aria-hidden or closing the modal', async () => {
    window.scrollTo = vi.fn()
    const onDialogOpenChange = vi.fn()
    const onChange = vi.fn()
    render(() => (
      <KDialog open={true} onOpenChange={onDialogOpenChange}>
        <KDialog.Portal>
          <KDialog.Content>
            <ModelThinkingPicker
              value="inherit"
              models={MODELS}
              allowInherit
              ariaLabel="Modal picker"
              onChange={onChange}
            />
          </KDialog.Content>
        </KDialog.Portal>
      </KDialog>
    ))
    await new Promise((r) => setTimeout(r, 0))

    const trigger = screen.getByRole('button', { name: 'Modal picker' })
    fireEvent.click(trigger)
    flush()
    await new Promise((r) => setTimeout(r, 0))

    const option = screen.getByRole('option', { name: /Plain Fast/i })
    expect(option.closest('[aria-hidden="true"]')).toBeNull()

    // Escape closes only the picker, keeping the parent modal Dialog open.
    fireEvent.keyDown(document, { key: 'Escape' })
    flush()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(onDialogOpenChange).not.toHaveBeenCalled()

    // Reopen and pick an option without dismissing the modal Dialog.
    fireEvent.click(trigger)
    flush()
    await new Promise((r) => setTimeout(r, 0))
    const option2 = screen.getByRole('option', { name: /Plain Fast/i })
    expect(option2.closest('[aria-hidden="true"]')).toBeNull()
    fireEvent.pointerDown(option2)
    fireEvent.click(option2)
    flush()
    expect(onChange).toHaveBeenCalledWith({
      provider: 'local',
      modelId: 'plain-fast',
      thinkingLevel: 'off',
    })
    expect(onDialogOpenChange).not.toHaveBeenCalled()
  })
})
