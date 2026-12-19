import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionActions, type SessionActionDeps } from '../src/hooks/session/sessionActions'

/**
 * Pins the history mode `navigateTree` passes. It reloads after moving the leaf
 * WITHOUT clearing, so the list still holds the abandoned branch — merging would
 * leave that branch on screen. Flipping the argument broke no test before this.
 */

afterEach(() => vi.unstubAllGlobals())

function setup(result: { cancelled: boolean; leafId: string | null; editorText?: string }) {
  const navigateSessionTree = vi.fn(async () => result)
  // Stub pattern from tests/extensionUiDialogExpiry.test.ts.
  vi.stubGlobal('openpi', { navigateSessionTree })

  const loadInitialMessages = vi.fn()
  const setBranchLeafId = vi.fn()
  const setInput = vi.fn()

  const deps = {
    refs: {
      justSentPrompt: false,
      currentModelName: null,
      currentTurnStartMs: null,
      textareaEl: undefined,
    },
    input: () => '',
    setInput,
    ready: () => ({ sessionFile: '/tmp/s.jsonl' }),
    queueMode: () => 'prompt' as const,
    isShellRunning: () => false,
    setIsShellRunning: vi.fn(),
    currentModel: () => null,
    setCurrentModel: vi.fn(),
    setModels: vi.fn(),
    setError: vi.fn(),
    setMessages: vi.fn(),
    setThinkingLevelState: vi.fn(),
    setSessionNameState: vi.fn(),
    setBranchLeafId,
    refreshContextUsage: vi.fn(async () => {}),
    remoteSync: { markLocalActivity: vi.fn() },
    sessionHistory: { loadInitialMessages },
  } satisfies SessionActionDeps

  return { actions: createSessionActions(deps), loadInitialMessages, setInput, navigateSessionTree }
}

describe('navigateTree history mode (#71)', () => {
  it('replaces, because the abandoned branch is still on screen', async () => {
    const { actions, loadInitialMessages } = setup({
      cancelled: false,
      leafId: 'e1',
      editorText: 'hi',
    })

    await actions.navigateTree('e1')

    // Exact list, not `toHaveBeenCalledWith`: the latter passes if the mode is
    // also called with something else, or only on some paths.
    expect(loadInitialMessages.mock.calls).toEqual([['/tmp/s.jsonl', 'replace']])
  })

  it('still replaces when Pi returns no leaf or editor text', async () => {
    // The mode must not depend on the payload: a different result shape is not a
    // different history-mode decision.
    const { actions, loadInitialMessages } = setup({ cancelled: false, leafId: null })

    await actions.navigateTree('e1')

    expect(loadInitialMessages.mock.calls).toEqual([['/tmp/s.jsonl', 'replace']])
  })

  it('does not reload when the navigation was cancelled', async () => {
    const { actions, loadInitialMessages } = setup({ cancelled: true, leafId: null })

    await actions.navigateTree('e1')

    expect(loadInitialMessages).not.toHaveBeenCalled()
  })
})

describe('send justSentPrompt error cleanup', () => {
  it('clears refs.justSentPrompt when prompt() rejects and preserves it on steer() rejection', async () => {
    const prompt = vi.fn(async () => {
      throw new Error('prompt failed')
    })
    const steer = vi.fn(async () => {
      throw new Error('steer failed')
    })
    vi.stubGlobal('openpi', { prompt, steer })

    let mode: 'prompt' | 'steer' = 'prompt'
    const refs = {
      justSentPrompt: false,
      currentModelName: null,
      currentTurnStartMs: null,
      textareaEl: undefined,
    }
    const setError = vi.fn()
    const actions = createSessionActions({
      refs,
      input: () => 'hello',
      setInput: vi.fn(),
      ready: () => ({ sessionFile: 'durable://1', runtime: 'durable' }),
      queueMode: () => mode,
      isShellRunning: () => false,
      setIsShellRunning: vi.fn(),
      currentModel: () => null,
      setCurrentModel: vi.fn(),
      setModels: vi.fn(),
      setError,
      setMessages: vi.fn(),
      setThinkingLevelState: vi.fn(),
      setSessionNameState: vi.fn(),
      setBranchLeafId: vi.fn(),
      refreshContextUsage: vi.fn(async () => {}),
      remoteSync: { markLocalActivity: vi.fn() },
      sessionHistory: { loadInitialMessages: vi.fn() },
    })

    await actions.send()
    expect(refs.justSentPrompt).toBe(false)
    expect(setError).toHaveBeenLastCalledWith('prompt failed')

    mode = 'steer'
    refs.justSentPrompt = true
    await actions.send()
    expect(refs.justSentPrompt).toBe(true)
    expect(setError).toHaveBeenLastCalledWith('steer failed')
  })
})
