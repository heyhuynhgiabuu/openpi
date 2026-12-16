import type { ImageProcessor } from '@earendil-works/pi-durable/tools'
import type { UserInput } from '@earendil-works/pi-durable'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { SidecarMessage } from '../electron/pi/hostProtocol'
import type { ActiveDurableContext } from '../electron/session/durableMainCommands'
import {
  dispatchInputCommand,
  type InputCommandDeps,
  type InputHarness,
} from '../electron/session/durableMainInput'
import type { InputImageModelsRuntime } from '../electron/pi/durable/inputImages'
import { makeTestModel } from './helpers/testModel'

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const IMAGE = { data: PNG_1PX, mimeType: 'image/png' as const }

function makeWorld(options?: { vision?: boolean }) {
  const prompted: UserInput[] = []
  const queued: Array<{ content: UserInput; mode: string; displayText?: string }> = []
  const emitted: SidecarMessage[] = []
  const processor: ImageProcessor = {
    prepare: async (bytes, mimeType) => ({
      data: Buffer.from(bytes).toString('base64'),
      mimeType,
    }),
  }
  const harness: InputHarness = {
    renderInput: async (_id, text) => text,
    prompt: async (_id, content) => {
      prompted.push(content)
      return { status: 'done' }
    },
    queue: async (_id, content, mode, displayText) => {
      queued.push({
        content,
        mode,
        displayText: typeof displayText === 'string' ? displayText : displayText?.displayText,
      })
      return { settled: Promise.resolve({ status: 'done' }) }
    },
    getImageProcessor: async () => processor,
  }
  const model =
    options?.vision === false
      ? makeTestModel({ id: 'plain', name: 'Plain', input: ['text'] })
      : makeTestModel({ id: 'plain', name: 'Plain', input: ['text', 'image'] })
  const runtime: InputImageModelsRuntime = {
    models: { getModel: () => model },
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
  const deps: InputCommandDeps = {
    emitMessage: (message) => emitted.push(message),
    log: vi.fn(),
    syncActiveSessionRow: async () => undefined,
    getModelsRuntime: async () => runtime,
  }
  return { active, deps, harness, prompted, queued, emitted }
}

describe('durable input commands with images', () => {
  beforeEach(() => vi.clearAllMocks())

  it('prompt submits a content array with text and image parts', async () => {
    const world = makeWorld()
    await dispatchInputCommand(
      { type: 'prompt', text: 'look', images: [IMAGE] },
      world.active,
      world.harness,
      world.deps
    )
    expect(world.prompted).toHaveLength(1)
    const content = world.prompted[0]
    expect(Array.isArray(content)).toBe(true)
    if (!Array.isArray(content)) return
    expect(content.map((part) => part.type)).toEqual(['text', 'image'])
  })

  it('steer and follow_up queue content arrays with the display label', async () => {
    const world = makeWorld()
    await dispatchInputCommand(
      { type: 'steer', text: 'look', images: [IMAGE] },
      world.active,
      world.harness,
      world.deps
    )
    await dispatchInputCommand(
      { type: 'follow_up', text: '', images: [IMAGE] },
      world.active,
      world.harness,
      world.deps
    )
    expect(world.queued).toHaveLength(2)
    expect(world.queued[0]?.mode).toBe('steer')
    expect(world.queued[0]?.displayText).toBe('look [1 image]')
    expect(world.queued[1]?.mode).toBe('followUp')
    expect(world.queued[1]?.displayText).toBe('[1 image]')
    expect(Array.isArray(world.queued[0]?.content)).toBe(true)
  })

  it('text-only prompts still submit plain strings', async () => {
    const world = makeWorld()
    await dispatchInputCommand(
      { type: 'prompt', text: 'plain' },
      world.active,
      world.harness,
      world.deps
    )
    expect(world.prompted).toEqual(['plain'])
  })

  it('non-vision models get session_error and nothing is submitted', async () => {
    const world = makeWorld({ vision: false })
    await dispatchInputCommand(
      { type: 'prompt', text: 'look', images: [IMAGE] },
      world.active,
      world.harness,
      world.deps
    )
    expect(world.prompted).toHaveLength(0)
    const error = world.emitted.find((m) => m.type === 'session_error')
    expect(error).toBeTruthy()
    if (error?.type === 'session_error') {
      expect(error.message).toContain('does not accept image input')
    }
  })

  it('non-vision steer is also blocked before queueing', async () => {
    const world = makeWorld({ vision: false })
    await dispatchInputCommand(
      { type: 'steer', text: 'look', images: [IMAGE] },
      world.active,
      world.harness,
      world.deps
    )
    expect(world.queued).toHaveLength(0)
    expect(world.emitted.some((m) => m.type === 'session_error')).toBe(true)
  })
})
