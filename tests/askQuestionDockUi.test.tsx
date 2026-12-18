// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtensionUiOverlay } from '../src/components/ExtensionUiOverlay'
import { AskQuestionDock } from '../src/components/workbench/AskQuestionDock'
import { createSessionEventHandle } from '../src/hooks/session/sessionEventPipe'
import { useAgentRunMetrics } from '../src/hooks/useAgentRunMetrics'
import { ASK_QUESTION_MAX_OTHER_CHARS, parseAskQuestionResponse } from '../src/lib/askQuestionTypes'
import { resetExtensionUiStore } from '../src/lib/extensionUiStore'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../src/lib/extensionUiTypes'
import type { SessionEvent } from '../src/lib/ipc'
import { overlaysOpen } from '../src/lib/overlayState'

function stubOpenPi() {
  let onRequest: ((req: ExtensionUiRequest) => void) | undefined
  let onEvent: ((ev: SessionEvent) => void) | undefined
  const resolveExtensionUi = vi.fn(async (_res: ExtensionUiResponse) => undefined)
  Object.defineProperty(window, 'openpi', {
    configurable: true,
    value: {
      onExtensionUiRequest: (cb: (req: ExtensionUiRequest) => void) => {
        onRequest = cb
        return () => {
          onRequest = undefined
        }
      },
      onSessionEvent: (cb: (ev: SessionEvent) => void) => {
        onEvent = cb
        return () => {
          onEvent = undefined
        }
      },
      resolveExtensionUi,
    },
  })
  return {
    emitRequest: (req: ExtensionUiRequest) => onRequest?.(req),
    emitEvent: (ev: SessionEvent) => onEvent?.(ev),
    resolveExtensionUi,
  }
}

afterEach(() => {
  cleanup()
  resetExtensionUiStore()
  flush()
})

describe('AskQuestionDock UI & disjoint overlay routing', () => {
  it('renders numbered options with Recommended badge, submits single-select answer, and stops Escape propagation', () => {
    const api = stubOpenPi()
    const windowEscape = vi.fn()
    window.addEventListener('keydown', windowEscape)
    try {
      const { getByText, getByRole, queryByRole } = render(() => (
        <AskQuestionDock activeConversationId={10} />
      ))
      api.emitRequest({
        id: 'gate:1:ask:c1',
        method: 'ask_question',
        title: 'Choose direction',
        questions: [
          {
            question: 'Choose direction?',
            options: ['(Recommended) Ship PRs first', 'Start Phase 2B now'],
          },
        ],
        context: { conversationId: 10 },
      })
      flush()

      expect(getByText('Choose direction?')).toBeTruthy()
      expect(getByText('Recommended')).toBeTruthy()
      expect(getByText('Ship PRs first')).toBeTruthy()

      const submitBtn = getByRole('button', { name: /Submit/i })
      expect(submitBtn.hasAttribute('disabled')).toBe(true)

      const region = getByRole('region', { name: 'Agent question' })
      // Modifier + digit (e.g. Cmd+1) must bubble to window and NOT select option 1.
      fireEvent.keyDown(region, { key: '1', metaKey: true })
      flush()
      expect(windowEscape).toHaveBeenCalledTimes(1)
      expect(submitBtn.hasAttribute('disabled')).toBe(true)
      windowEscape.mockClear()

      // Escape inside the card must NOT bubble to window interruptAgent listener.
      fireEvent.keyDown(region, { key: 'Escape' })
      flush()
      expect(windowEscape).not.toHaveBeenCalled()
      // Card collapsed -> expand back.
      expect(queryByRole('radiogroup')).toBeNull()
      fireEvent.click(getByRole('button', { name: 'Expand question' }))
      flush()

      fireEvent.click(getByText('Ship PRs first'))
      flush()
      const submitAfterExpand = getByRole('button', { name: /Submit/i })
      expect(submitAfterExpand.hasAttribute('disabled')).toBe(false)
      fireEvent.click(submitAfterExpand)
      flush()

      expect(api.resolveExtensionUi).toHaveBeenCalledTimes(1)
      const sent = api.resolveExtensionUi.mock.calls[0]?.[0]
      expect(sent?.id).toBe('gate:1:ask:c1')
      expect(parseAskQuestionResponse(sent?.value)).toEqual({
        answers: [{ questionIndex: 0, selected: ['(Recommended) Ship PRs first'] }],
      })
    } finally {
      window.removeEventListener('keydown', windowEscape)
    }
  })

  it('supports multi-select + inline Other, multi-question stepping, Skip, and state reset per request.id', () => {
    const api = stubOpenPi()
    const { getByText, getByRole, getByLabelText } = render(() => (
      <AskQuestionDock activeConversationId={5} />
    ))

    api.emitRequest({
      id: 'gate:2:ask:c2',
      method: 'ask_question',
      title: 'Preferences',
      questions: [
        { question: 'Pick features', options: ['Search', 'Review'], isMultiSelect: true },
        { question: 'Target OS?', options: ['macOS', 'Linux'] },
      ],
      context: { conversationId: 5 },
    })
    flush()

    expect(getByText('Multiple')).toBeTruthy()
    expect(getByText('1/2')).toBeTruthy()
    fireEvent.click(getByText('Search'))
    fireEvent.input(getByLabelText('Other answer'), { target: { value: 'Shortcuts' } })
    flush()
    fireEvent.click(getByRole('button', { name: /Next$/i }))
    flush()

    expect(getByText('Target OS?')).toBeTruthy()
    expect(getByText('2/2')).toBeTruthy()
    fireEvent.click(getByRole('button', { name: 'Skip' }))
    flush()

    const sent = api.resolveExtensionUi.mock.calls[0]?.[0]
    expect(parseAskQuestionResponse(sent?.value)).toEqual({
      answers: [
        { questionIndex: 0, selected: ['Search'], other: 'Shortcuts' },
        { questionIndex: 1, selected: [], skipped: true },
      ],
    })

    // Emit a second request -> step resets to 0 and dismiss sends cancelled: true.
    api.emitRequest({
      id: 'gate:3:ask:c3',
      method: 'ask_question',
      title: 'Follow-up',
      questions: [{ question: 'Continue?', options: ['Yes', 'No'] }],
      context: { conversationId: 5 },
    })
    flush()
    expect(getByText('Continue?')).toBeTruthy()
    fireEvent.click(getByRole('button', { name: 'Dismiss question' }))
    flush()
    expect(api.resolveExtensionUi).toHaveBeenLastCalledWith({
      id: 'gate:3:ask:c3',
      cancelled: true,
    })

    // Oversized Other answer (> 4000 chars) clamps cleanly instead of throwing on submit.
    api.emitRequest({
      id: 'gate:4:ask:long',
      method: 'ask_question',
      title: 'Long answer?',
      questions: [{ question: 'Long answer?', options: ['A', 'B'] }],
      context: { conversationId: 5 },
    })
    flush()
    const longInput = getByLabelText('Other answer')
    expect(longInput.getAttribute('maxlength')).toBe(String(ASK_QUESTION_MAX_OTHER_CHARS))
    fireEvent.input(longInput, {
      target: { value: 'x'.repeat(ASK_QUESTION_MAX_OTHER_CHARS + 500) },
    })
    flush()
    fireEvent.click(getByRole('button', { name: /Submit/i }))
    flush()
    const longSent = api.resolveExtensionUi.mock.calls[2]?.[0]
    expect(parseAskQuestionResponse(longSent?.value)).toEqual({
      answers: [
        { questionIndex: 0, selected: [], other: 'x'.repeat(ASK_QUESTION_MAX_OTHER_CHARS) },
      ],
    })
  })

  it('keeps ExtensionUiOverlay disjoint (no head-of-line deadlock) and isolates non-active conversations', () => {
    const api = stubOpenPi()
    const [activeId, setActiveId] = createSignal<number | null>(1)
    const { queryByRole, getByText } = render(() => (
      <>
        <AskQuestionDock activeConversationId={activeId()} />
        <ExtensionUiOverlay activeRootConversationId={activeId()} />
      </>
    ))

    // 1. An ask_question without context or for another conversation must NOT block a confirm modal
    //    or flip overlaysOpen() to true.
    api.emitRequest({
      id: 'gate:4:ask:bg',
      method: 'ask_question',
      title: 'Background Q',
      questions: [{ question: 'Background question?', options: ['A', 'B'] }],
      context: { conversationId: 99 },
    })
    flush()
    expect(queryByRole('region', { name: 'Agent question' })).toBeNull()
    expect(overlaysOpen()).toBe(false)

    // 2. A confirm modal behind it renders immediately without head-of-line deadlock.
    api.emitRequest({
      id: 'gate:5:policy:c1',
      method: 'confirm',
      title: 'Allow bash?',
      message: 'rm -rf tmp',
      context: { conversationId: 1 },
    })
    flush()
    expect(getByText('Allow bash?')).toBeTruthy()
    expect(overlaysOpen()).toBe(true)

    // 3. Switching to conversation 99 reveals its docked Question Card cleanly.
    setActiveId(99)
    flush()
    expect(getByText('Background question?')).toBeTruthy()
  })

  it('scopes ui_prompt_start/end awaitingPrompt updates in sessionEventPipe to activeConversationId', () => {
    const setAwaitingPrompt = vi.fn()
    const handle = createSessionEventHandle({
      refs: {
        justSentPrompt: false,
        currentModelName: null,
        currentTurnStartMs: null,
        textareaEl: undefined,
      },
      isDurableViewActive: () => true,
      activeConversationId: () => 10,
      refreshContextUsage: async () => {},
      remoteSync: { markLocalActivity: () => {} },
      agentRunMetrics: useAgentRunMetrics(),
      trackers: { dispatchEvent: () => false, clearFinished: () => {} },
      setIsStreaming: () => {},
      setAwaitingPrompt,
      setQueueMode: () => {},
      setSteeringQueue: () => {},
      setFollowUpQueue: () => {},
      setSessionNameState: () => {},
      setMessages: () => {},
      setBranchLeafId: () => {},
      setTreeVersion: () => {},
    })

    handle({
      type: 'ui_prompt_start',
      id: 'gate:9:ask:bg',
      kind: 'ask_question',
      title: 'Other session Q',
      conversationId: 99,
    })
    expect(setAwaitingPrompt).not.toHaveBeenCalled()

    handle({
      type: 'ui_prompt_start',
      id: 'gate:10:ask:cur',
      kind: 'ask_question',
      title: 'Active session Q',
      conversationId: 10,
    })
    expect(setAwaitingPrompt).toHaveBeenCalledWith({ title: 'Active session Q' })
  })
})
