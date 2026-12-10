// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelInfo, SessionReady } from '../src/lib/ipc'
import { registerRefreshEffects } from '../src/hooks/session/sessionIpcWiring'
import { createSessionActions } from '../src/hooks/session/sessionActions'

const sampleModel: ModelInfo = {
  id: 'claude-sonnet-4-5',
  name: 'Claude Sonnet 4.5',
  provider: 'anthropic',
  reasoning: true,
  contextWindow: 200_000,
}

describe('Deferred workspace model loading & refresh', () => {
  const originalOpenPi = window.openpi

  afterEach(() => {
    window.openpi = originalOpenPi
  })

  it('loads available models even when SessionReady.model is null (deferred workspace)', async () => {
    const getModels = vi.fn(async () => [sampleModel])
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      writable: true,
      value: { ...originalOpenPi, getModels },
    })

    const setModels = vi.fn()
    const setCurrentModel = vi.fn()

    let setReady!: (value: SessionReady | null) => void
    const dispose = createRoot((d) => {
      const [ready, updateReady] = createSignal<SessionReady | null>(null)
      setReady = updateReady
      const [currentModel] = createSignal<ModelInfo | null>(null)
      const fakeIndex = {
        sessionQuery: () => '',
        sortBy: () => 'updated' as const,
        groupBy: () => 'workspace' as const,
        showRecent: () => true,
        loadSessionIndex: async () => undefined,
      }

      registerRefreshEffects({
        ready,
        currentModel,
        setCurrentModel,
        setModels,
        setTextareaFocus: () => undefined,
        sessionIndex: fakeIndex,
      })
      return d
    })

    setReady({
      cwd: '/tmp/repo',
      sessionFile: null,
      sessionId: null,
      sessionName: null,
      model: null,
      thinkingLevel: null,
    })
    flush()

    await Promise.resolve()
    await Promise.resolve()

    expect(getModels).toHaveBeenCalledTimes(1)
    expect(setModels).toHaveBeenCalledWith([sampleModel])
    expect(setCurrentModel).toHaveBeenCalledWith(sampleModel)
    dispose()
  })

  it('auto-selects and persists the first model in refreshModels when currentModel is null', async () => {
    const getModels = vi.fn(async () => [sampleModel])
    const setModel = vi.fn(async () => undefined)
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      writable: true,
      value: { ...originalOpenPi, getModels, setModel },
    })

    const setModels = vi.fn()
    const setCurrentModel = vi.fn()

    const actions = createSessionActions({
      refs: {
        justSentPrompt: false,
        currentModelName: null,
        currentTurnStartMs: null,
        textareaEl: undefined,
      },
      input: () => '',
      setInput: () => undefined,
      ready: () => ({ sessionFile: null, runtime: 'durable' }),
      queueMode: () => 'prompt',
      isShellRunning: () => false,
      setIsShellRunning: () => undefined,
      currentModel: () => null,
      setCurrentModel,
      setModels,
      setError: () => undefined,
      setMessages: () => undefined,
      setThinkingLevelState: () => undefined,
      setSessionNameState: () => undefined,
      setBranchLeafId: () => undefined,
      refreshContextUsage: async () => undefined,
      remoteSync: { markLocalActivity: () => undefined },
      sessionHistory: { loadInitialMessages: () => undefined },
    })

    actions.refreshModels()
    await Promise.resolve()
    await Promise.resolve()

    expect(setModels).toHaveBeenCalledWith([sampleModel])
    expect(setCurrentModel).toHaveBeenCalledWith(sampleModel)
    expect(setModel).toHaveBeenCalledWith({
      provider: sampleModel.provider,
      modelId: sampleModel.id,
    })
  })
})
