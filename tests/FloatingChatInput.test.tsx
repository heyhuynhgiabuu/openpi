import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FloatingChatInput } from '../src/components/workbench/FloatingChatInput'
import { buildFloatingChatProps } from '../src/components/workbench/floatingChatProps'
import type { QueueMode } from '../src/hooks/useOpenPiSession'
import type { CoreSlashCommand } from '../src/lib/coreCommands'

afterEach(() => {
  cleanup()
})

function createSessionHarness(initial: string, streaming = false, queueMode: QueueMode = 'prompt') {
  const [input, setInputSignal] = createSignal(initial)
  const setInput = vi.fn((value: string) => {
    setInputSignal(value)
  })
  const handleSend = vi.fn(async () => undefined)
  return {
    input,
    setInput,
    handleSend,
    session: {
      get input() {
        return input()
      },
      get isStreaming() {
        return streaming
      },
      get queueMode() {
        return queueMode
      },
      setInput,
    },
    fm: { handleSend },
  }
}

function makeCommand(
  slash: string,
  onSelect: (arg: string) => boolean | undefined
): CoreSlashCommand {
  return {
    id: `test.${slash}`,
    slash,
    name: `/${slash}`,
    description: `Test ${slash}`,
    category: 'session',
    onSelect,
  }
}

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

  it('keeps Send disabled when streaming with empty input and does not submit on Enter', () => {
    const onSend = vi.fn()
    render(() => (
      <FloatingChatInput
        value=""
        isStreaming
        onInput={vi.fn()}
        onSend={onSend}
        onAbort={vi.fn()}
        onRestoreSplit={vi.fn()}
      />
    ))

    expect(screen.getByLabelText('Stop generation')).toBeTruthy()
    const sendBtn = screen.getByLabelText('Send message')
    if (!(sendBtn instanceof HTMLButtonElement)) throw new Error('expected HTMLButtonElement')
    expect(sendBtn.disabled).toBe(true)

    fireEvent.keyDown(screen.getByLabelText('Message agent'), { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('allows submitting while streaming and still exposes Stop', () => {
    const onAbort = vi.fn()
    const onSend = vi.fn()
    render(() => (
      <FloatingChatInput
        value="follow up"
        isStreaming
        queueMode="steer"
        onInput={vi.fn()}
        onSend={onSend}
        onAbort={onAbort}
        onRestoreSplit={vi.fn()}
      />
    ))

    const input = screen.getByLabelText('Message agent')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)

    const sendBtn = screen.getByLabelText('Send message')
    expect(sendBtn.getAttribute('title')).toBe('Interrupt after tool calls')
    fireEvent.click(sendBtn)
    expect(onSend).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByLabelText('Stop generation'))
    expect(onAbort).toHaveBeenCalledTimes(1)
  })

  it('sets Send tooltip according to streaming state and queueMode', () => {
    const cases: Array<{
      isStreaming: boolean
      queueMode: QueueMode | undefined
      expectedTitle: string
    }> = [
      { isStreaming: false, queueMode: 'steer', expectedTitle: 'Send message' },
      { isStreaming: true, queueMode: 'steer', expectedTitle: 'Interrupt after tool calls' },
      { isStreaming: true, queueMode: 'followup', expectedTitle: 'Queue follow-up' },
      { isStreaming: true, queueMode: 'prompt', expectedTitle: 'Send while running' },
    ]
    for (const entry of cases) {
      const { unmount } = render(() => (
        <FloatingChatInput
          value="hi"
          isStreaming={entry.isStreaming}
          queueMode={entry.queueMode}
          onInput={vi.fn()}
          onSend={vi.fn()}
          onAbort={vi.fn()}
          onRestoreSplit={vi.fn()}
        />
      ))
      expect(screen.getByLabelText('Send message').getAttribute('title')).toBe(entry.expectedTitle)
      unmount()
    }
  })
})

describe('buildFloatingChatProps', () => {
  it('treats whitespace-only input as a no-op', () => {
    const h = createSessionHarness('   \t\n  ')
    const props = buildFloatingChatProps(h.session, h.fm, vi.fn(), () => [])
    props.onSend()
    expect(h.setInput).not.toHaveBeenCalled()
    expect(h.handleSend).not.toHaveBeenCalled()
  })

  it('dispatches core slash commands with args and clears input', () => {
    const onCompact = vi.fn(() => true)
    const h = createSessionHarness('/compact keep tests')
    const props = buildFloatingChatProps(h.session, h.fm, vi.fn(), () => [
      makeCommand('compact', onCompact),
    ])
    props.onSend()
    flush()
    expect(onCompact).toHaveBeenCalledWith('keep tests')
    expect(h.input()).toBe('')
    expect(h.handleSend).not.toHaveBeenCalled()
  })

  it('preserves onPrefillInput when submitting /name with or without trailing spaces', () => {
    for (const raw of ['/name', '/name   ']) {
      const h = createSessionHarness(raw)
      const onName = vi.fn(() => {
        h.session.setInput('/name ')
        return true
      })
      const props = buildFloatingChatProps(h.session, h.fm, vi.fn(), () => [
        makeCommand('name', onName),
      ])
      props.onSend()
      flush()
      expect(onName).toHaveBeenCalledWith('')
      expect(h.input()).toBe('/name ')
      expect(h.handleSend).not.toHaveBeenCalled()
    }
  })

  it('parses tab and newline delimiters for core slash commands', () => {
    const onCompact = vi.fn(() => true)
    const onBtw = vi.fn(() => true)
    const commands = () => [makeCommand('compact', onCompact), makeCommand('btw', onBtw)]

    const tabHarness = createSessionHarness('/compact\tkeep tests')
    buildFloatingChatProps(tabHarness.session, tabHarness.fm, vi.fn(), commands).onSend()
    flush()
    expect(onCompact).toHaveBeenCalledWith('keep tests')
    expect(tabHarness.input()).toBe('')
    expect(tabHarness.handleSend).not.toHaveBeenCalled()

    const newlineHarness = createSessionHarness('/btw\nwhat is this?')
    buildFloatingChatProps(newlineHarness.session, newlineHarness.fm, vi.fn(), commands).onSend()
    flush()
    expect(onBtw).toHaveBeenCalledWith('what is this?')
    expect(newlineHarness.input()).toBe('')
    expect(newlineHarness.handleSend).not.toHaveBeenCalled()
  })

  it('restores raw input and falls through to handleSend when core command returns false', () => {
    const raw = '  /custom arg  '
    const h = createSessionHarness(raw)
    const onCustom = vi.fn(() => {
      expect(h.setInput).toHaveBeenCalledWith('')
      return false
    })
    const props = buildFloatingChatProps(h.session, h.fm, vi.fn(), () => [
      makeCommand('custom', onCustom),
    ])
    props.onSend()
    flush()
    expect(onCustom).toHaveBeenCalledWith('arg')
    expect(h.setInput).toHaveBeenNthCalledWith(1, '')
    expect(h.setInput).toHaveBeenNthCalledWith(2, raw)
    expect(h.input()).toBe(raw)
    expect(h.handleSend).toHaveBeenCalledTimes(1)
  })

  it('forwards queueMode from session to FloatingChatInputProps', () => {
    const h = createSessionHarness('hello', true, 'followup')
    const props = buildFloatingChatProps(h.session, h.fm, vi.fn(), () => [])
    expect(props.queueMode).toBe('followup')
  })

  it('falls through to handleSend for unknown slash commands and plain messages', () => {
    for (const text of ['/unknown arg', 'plain message']) {
      const h = createSessionHarness(text)
      const props = buildFloatingChatProps(h.session, h.fm, vi.fn(), () => [])
      props.onSend()
      flush()
      expect(h.setInput).not.toHaveBeenCalled()
      expect(h.input()).toBe(text)
      expect(h.handleSend).toHaveBeenCalledTimes(1)
    }
  })
})
