import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Api, Model } from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOpenPiSettingsStore } from '../electron/services/settingsStore'
import { resolveModelThinkingLevel } from '../electron/session/durableAuthSync'
import {
  clearSessionState,
  setPendingModel,
  setPendingThinkingLevel,
  setSessionHostDurableHost,
  setSessionHostMainWindow,
  showDeferredWorkspace,
  startSession,
} from '../electron/session/sessionHost'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import { createSessionEventHandle } from '../src/hooks/session/sessionEventPipe'
import type { SessionReady } from '../src/lib/ipc'

const tmpDirs: string[] = []
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-thinking-'))
  tmpDirs.push(dir)
  return dir
}

function makeModel(overrides: Partial<Model<Api>> = {}): Model<Api> {
  return {
    id: 'claude-opus-4-6',
    name: 'Claude Opus 4.6',
    api: 'anthropic-messages',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    reasoning: true,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 16_384,
    thinkingLevelMap: { xhigh: 'xhigh', max: 'max' },
    ...overrides,
  } as Model<Api>
}

afterEach(() => {
  clearSessionState()
  setSessionHostDurableHost(null)
  setSessionHostMainWindow(null)
  setPendingModel(null)
  setPendingThinkingLevel(null)
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('settingsStore thinking defaults', () => {
  it('reads global and trusted project defaultThinkingLevel and modelThinkingLevels', () => {
    const agentDir = makeTmpDir()
    const cwd = makeTmpDir()
    fs.writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({
        defaultThinkingLevel: 'high',
        modelThinkingLevels: { 'anthropic/claude-opus-4-6': 'max' },
      })
    )
    fs.mkdirSync(path.join(cwd, '.pi'), { recursive: true })
    fs.writeFileSync(
      path.join(cwd, '.pi', 'settings.json'),
      JSON.stringify({
        defaultThinkingLevel: 'medium',
        modelThinkingLevels: { 'openai/o3': 'low' },
      })
    )

    const untrusted = createOpenPiSettingsStore({ agentDir, cwd, projectTrusted: false })
    expect(untrusted.getDefaultThinkingLevel()).toBe('high')
    expect(untrusted.getModelThinkingLevels()).toEqual({ 'anthropic/claude-opus-4-6': 'max' })

    const trusted = createOpenPiSettingsStore({ agentDir, cwd, projectTrusted: true })
    expect(trusted.getDefaultThinkingLevel()).toBe('medium')
    expect(trusted.getModelThinkingLevels()).toEqual({
      'anthropic/claude-opus-4-6': 'max',
      'openai/o3': 'low',
    })
  })

  it('updates modelThinkingLevels entry on setDefaultThinkingLevel only when already present', () => {
    const agentDir = makeTmpDir()
    fs.writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({
        defaultThinkingLevel: 'high',
        modelThinkingLevels: { 'anthropic/claude-opus-4-6': 'max' },
      })
    )

    const store = createOpenPiSettingsStore({ agentDir })
    store.setDefaultThinkingLevel('medium', 'anthropic/claude-opus-4-6')
    expect(store.getDefaultThinkingLevel()).toBe('medium')
    expect(store.getModelThinkingLevels()).toEqual({ 'anthropic/claude-opus-4-6': 'medium' })

    store.setDefaultThinkingLevel('low', 'openai/gpt-5')
    expect(store.getModelThinkingLevels()).toEqual({ 'anthropic/claude-opus-4-6': 'medium' })
  })
})

describe('resolveModelThinkingLevel', () => {
  it('prefers override > modelThinkingLevels > defaultThinkingLevel and clamps to model', () => {
    const settings = {
      getDefaultThinkingLevel: () => 'medium',
      getModelThinkingLevels: () => ({ 'anthropic/claude-opus-4-6': 'max' }),
    }
    const opus = makeModel()
    expect(resolveModelThinkingLevel(opus, settings)).toBe('max')
    expect(resolveModelThinkingLevel(opus, settings, 'low')).toBe('low')

    const noMax = makeModel({ id: 'claude-sonnet-4-5', thinkingLevelMap: undefined })
    expect(
      resolveModelThinkingLevel(noMax, { ...settings, getDefaultThinkingLevel: () => 'max' })
    ).toBe('high')

    const nonReasoning = makeModel({ id: 'gpt-4o-mini', reasoning: false })
    expect(resolveModelThinkingLevel(nonReasoning, settings, 'high')).toBe('off')
  })
})

describe('sessionEventPipe thinking_changed', () => {
  it('updates thinking level even when durable view is active', () => {
    const setThinkingLevelState = vi.fn()
    const handle = createSessionEventHandle({
      refs: {
        justSentPrompt: false,
        currentModelName: null,
        currentTurnStartMs: null,
        textareaEl: undefined,
      },
      isDurableViewActive: () => true,
      refreshContextUsage: async () => undefined,
      remoteSync: { markLocalActivity: () => undefined },
      agentRunMetrics: {
        start: () => undefined,
        addTurn: () => undefined,
        finish: () => undefined,
      } as unknown as Parameters<typeof createSessionEventHandle>[0]['agentRunMetrics'],
      trackers: { dispatchEvent: () => false, clearFinished: () => undefined },
      setIsStreaming: () => undefined,
      setAwaitingPrompt: () => undefined,
      setQueueMode: () => undefined,
      setSteeringQueue: () => undefined,
      setFollowUpQueue: () => undefined,
      setSessionNameState: () => undefined,
      setThinkingLevelState,
      setMessages: () => undefined,
      setBranchLeafId: () => undefined,
      setTreeVersion: () => undefined,
    })

    handle({ type: 'thinking_changed', level: 'max' })
    expect(setThinkingLevelState).toHaveBeenCalledWith('max')
  })
})

describe('sessionHost deferred thinking & in-flight pending choices', () => {
  it('emits resolved default thinkingLevel on showDeferredWorkspace', async () => {
    const sent: unknown[] = []
    setSessionHostMainWindow({
      isDestroyed: () => false,
      webContents: { send: (_ch: string, payload: unknown) => sent.push(payload) },
    } as unknown as Parameters<typeof setSessionHostMainWindow>[0])
    setSessionHostDurableHost({
      resolveDefaultSession: vi.fn(async () => ({
        model: {
          id: 'claude-opus-4-6',
          name: 'Claude Opus 4.6',
          provider: 'anthropic',
          reasoning: true,
          contextWindow: 200_000,
          thinkingLevels: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
        },
        thinkingLevel: 'max',
      })),
    } as unknown as DurableMainHost)

    await showDeferredWorkspace('/tmp/openpi-deferred')
    const ready = sent[0] as SessionReady
    expect(ready.thinkingLevel).toBe('max')
    expect(ready.model?.id).toBe('claude-opus-4-6')
  })

  it('applies pending choices made during startSession to the opened session and does not leak', async () => {
    let resolveStart!: (ready: SessionReady) => void
    const sendCommand = vi.fn(() => true)
    const startMock = vi.fn(
      () =>
        new Promise<SessionReady>((resolve) => {
          resolveStart = resolve
        })
    )
    setSessionHostDurableHost({
      startSession: startMock,
      sendCommand,
    } as unknown as DurableMainHost)

    const p1 = startSession('/tmp/ws-1')
    // Simulate user changing model & thinking while startSession is awaiting.
    setPendingModel({ provider: 'openai', modelId: 'o3' })
    setPendingThinkingLevel('high')

    resolveStart({
      cwd: '/tmp/ws-1',
      sessionFile: 'durable://1',
      sessionId: 'durable-1',
      sessionName: null,
      model: null,
      thinkingLevel: 'off',
      runtime: 'durable',
    })
    await p1

    expect(sendCommand).toHaveBeenCalledWith({
      type: 'set_model',
      provider: 'openai',
      modelId: 'o3',
    })
    expect(sendCommand).toHaveBeenCalledWith({ type: 'set_thinking', level: 'high' })

    // Next startSession must NOT receive the previous late pending choices.
    startMock.mockResolvedValueOnce({
      cwd: '/tmp/ws-2',
      sessionFile: 'durable://2',
      sessionId: 'durable-2',
      sessionName: null,
      model: null,
      thinkingLevel: 'off',
      runtime: 'durable',
    })
    await startSession('/tmp/ws-2')
    expect(startMock).toHaveBeenLastCalledWith(
      '/tmp/ws-2',
      expect.objectContaining({
        initialModel: undefined,
        initialThinkingLevel: undefined,
      })
    )
  })
})
