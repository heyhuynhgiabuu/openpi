import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { SidecarMessage } from '../electron/pi/hostProtocol'
import type { MultiDurableHarness } from '../electron/pi/durable/multiHarnessTypes'
import {
  dispatchDurableCommand,
  type ActiveDurableContext,
  type DurableMainCommandDeps,
} from '../electron/session/durableMainCommands'

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const IMAGE = { data: PNG_1PX, mimeType: 'image/png' as const }

function makeWorld(options?: { vision?: boolean }) {
  const prompted: unknown[] = []
  const queued: Array<{ content: unknown; mode: string; displayText?: string }> = []
  const emitted: SidecarMessage[] = []
  const processor = {
    prepare: async (bytes: Uint8Array, mimeType: string) => ({
      data: Buffer.from(bytes).toString('base64'),
      mimeType,
    }),
  }
  const harness = {
    renderInput: async (_id: number, text: string) => text,
    prompt: async (_id: number, content: unknown) => {
      prompted.push(content)
      return { status: 'done' }
    },
    queue: async (_id: number, content: unknown, mode: string, displayText?: string) => {
      queued.push({ content, mode, displayText })
      return { settled: Promise.resolve({ status: 'done' }) }
    },
    getImageProcessor: async () => processor,
  }
  const textOnlyModel = { id: 'plain', name: 'Plain', input: ['text'] }
  const visionModel = { id: 'plain', name: 'Plain', input: ['text', 'image'] }
  const runtime = {
    models: {
      getModel: () => (options?.vision === false ? textOnlyModel : visionModel),
    },
  }
  const active: ActiveDurableContext = {
    conversationId: 1,
    rootConversationId: 1,
    ownerTaskId: null,
    sessionId: 's',
    cwd: '/tmp/ws',
    startedAt: new Date().toISOString(),
    sessionName: null,
    model: { id: 'plain', name: 'Plain', provider: 'faux', reasoning: false, contextWindow: 1000 },
    thinkingLevel: 'off',
    thinkingLevels: ['off'],
    streaming: false,
  }
  const deps = {
    getActive: () => active,
    getHarness: async () => harness as unknown as MultiDurableHarness,
    getModelsRuntime: async () => runtime as never,
    getAgentDir: () => '/tmp/agent',
    emitMessage: (message: SidecarMessage) => emitted.push(message),
    log: vi.fn(),
    syncActiveSessionRow: async () => undefined,
    openForkedConversation: vi.fn() as never,
    switchActiveBranch: vi.fn() as never,
    reloadActive: vi.fn() as never,
  } satisfies Partial<DurableMainCommandDeps>
  return { active, deps: deps as DurableMainCommandDeps, prompted, queued, emitted }
}

describe('durable input commands with images', () => {
  beforeEach(() => vi.clearAllMocks())

  it('prompt submits a content array with text and image parts', async () => {
    const world = makeWorld()
    await dispatchDurableCommand({ type: 'prompt', text: 'look', images: [IMAGE] }, world.deps)
    expect(world.prompted).toHaveLength(1)
    const content = world.prompted[0]
    expect(Array.isArray(content)).toBe(true)
    if (!Array.isArray(content)) return
    expect(content.map((part) => (part as { type: string }).type)).toEqual(['text', 'image'])
  })

  it('steer and follow_up queue content arrays with the display label', async () => {
    const world = makeWorld()
    await dispatchDurableCommand({ type: 'steer', text: 'look', images: [IMAGE] }, world.deps)
    await dispatchDurableCommand({ type: 'follow_up', text: '', images: [IMAGE] }, world.deps)
    expect(world.queued).toHaveLength(2)
    expect(world.queued[0]?.mode).toBe('steer')
    expect(world.queued[0]?.displayText).toBe('look [1 image]')
    expect(world.queued[1]?.mode).toBe('followUp')
    expect(world.queued[1]?.displayText).toBe('[1 image]')
    expect(Array.isArray(world.queued[0]?.content)).toBe(true)
  })

  it('text-only prompts still submit plain strings', async () => {
    const world = makeWorld()
    await dispatchDurableCommand({ type: 'prompt', text: 'plain' }, world.deps)
    expect(world.prompted).toEqual(['plain'])
  })

  it('non-vision models get session_error and nothing is submitted', async () => {
    const world = makeWorld({ vision: false })
    await dispatchDurableCommand({ type: 'prompt', text: 'look', images: [IMAGE] }, world.deps)
    expect(world.prompted).toHaveLength(0)
    const error = world.emitted.find((m) => m.type === 'session_error')
    expect(error).toBeTruthy()
    if (error?.type === 'session_error') {
      expect(error.message).toContain('does not accept image input')
    }
  })

  it('non-vision steer is also blocked before queueing', async () => {
    const world = makeWorld({ vision: false })
    await dispatchDurableCommand({ type: 'steer', text: 'look', images: [IMAGE] }, world.deps)
    expect(world.queued).toHaveLength(0)
    expect(world.emitted.some((m) => m.type === 'session_error')).toBe(true)
  })
})
