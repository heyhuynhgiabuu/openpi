import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FloatingChatInput } from '../src/components/workbench/FloatingChatInput'

afterEach(() => {
  cleanup()
})

describe('FloatingChatInput', () => {
  it('submits on Enter and skips submit on Shift+Enter', () => {
    const onInput = vi.fn()
    const onSend = vi.fn()
    const onRestoreSplit = vi.fn()
    render(() => (
      <FloatingChatInput
        value="hello world"
        isStreaming={false}
        onInput={onInput}
        onSend={onSend}
        onAbort={vi.fn()}
        onRestoreSplit={onRestoreSplit}
      />
    ))

    const input = screen.getByLabelText('Message agent')
    fireEvent.input(input, { target: { value: 'updated' } })
    expect(onInput).toHaveBeenCalledWith('updated')

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(onSend).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByLabelText('Restore split view'))
    expect(onRestoreSplit).toHaveBeenCalledTimes(1)
  })

  it('shows Stop button while streaming and calls onAbort', () => {
    const onAbort = vi.fn()
    render(() => (
      <FloatingChatInput
        value=""
        isStreaming
        onInput={vi.fn()}
        onSend={vi.fn()}
        onAbort={onAbort}
        onRestoreSplit={vi.fn()}
      />
    ))

    fireEvent.click(screen.getByLabelText('Stop generation'))
    expect(onAbort).toHaveBeenCalledTimes(1)
  })
})
