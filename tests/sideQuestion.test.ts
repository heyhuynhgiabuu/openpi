import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Model,
} from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OpenPiModelsRuntime } from '../electron/services/credentials/modelsRuntime'
import { createSideQuestionService } from '../electron/services/sideQuestion'
import type { SideQuestionEvent } from '../src/lib/ipc'

const tempDirs: string[] = []

function makeTempWorkspace(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-btw-')))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

const fakeModel = {
  id: 'test-model',
  name: 'Test Model',
  provider: 'test-provider',
  api: 'openai-completions',
  baseUrl: 'https://example.invalid',
  reasoning: false,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4096,
} as unknown as Model<Api>

function makeFakeStream(chunks: string[], signal?: AbortSignal) {
  async function* gen(): AsyncGenerator<AssistantMessageEvent> {
    for (const chunk of chunks) {
      if (signal?.aborted) return
      await Promise.resolve()
      yield {
        type: 'text_delta',
        contentIndex: 0,
        delta: chunk,
        partial: {} as AssistantMessage,
      }
    }
  }
  const iter = gen()
  return {
    [Symbol.asyncIterator]: () => iter,
    result: async (): Promise<AssistantMessage> => ({
      role: 'assistant',
      content: [{ type: 'text', text: chunks.join('') }],
      api: fakeModel.api,
      provider: fakeModel.provider,
      model: fakeModel.id,
      usage: {
        input: 12,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 17,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: Date.now(),
    }),
  }
}

describe('SideQuestionService (/btw Option A pure pi-ai Q&A)', () => {
  it('streams with zero tools, injects transcript and safe @file attachments, and rejects traversal', async () => {
    const ws = makeTempWorkspace()
    fs.writeFileSync(path.join(ws, 'notes.ts'), 'export const answer = 42\n', 'utf-8')
    const outsideFile = path.join(path.dirname(ws), 'outside-secret.txt')
    fs.writeFileSync(outsideFile, 'TOP_SECRET', 'utf-8')

    let capturedContext: Context | null = null
    const streamSimple = vi.fn(
      (_model: Model<Api>, ctx: Context, opts?: { signal?: AbortSignal }) => {
        capturedContext = ctx
        return makeFakeStream(['The answer is ', '42.'], opts?.signal)
      }
    )

    const runtime = {
      models: {
        getModel: () => fakeModel,
        streamSimple,
      },
      chooseModel: vi.fn(),
    } as unknown as OpenPiModelsRuntime

    const service = createSideQuestionService({
      getModelsRuntime: async () => runtime,
      getActiveModelInfo: () => ({ provider: 'test-provider', modelId: 'test-model' }),
      getActiveCwd: () => ws,
      getAgentDir: () => ws,
      getRecentTranscript: async () => [
        { role: 'user', text: 'We are refactoring preview tabs.' },
        { role: 'assistant', text: 'Done with previewTabs.ts.' },
      ],
    })

    const events: SideQuestionEvent[] = []
    try {
      await service.ask(
        {
          requestId: 'req-1',
          question: 'What is answer in notes.ts?',
          attachedFiles: ['notes.ts', '../outside-secret.txt'],
          history: [],
        },
        (ev) => events.push(ev)
      )
    } finally {
      fs.rmSync(outsideFile, { force: true })
    }

    expect(streamSimple).toHaveBeenCalledTimes(1)
    expect(capturedContext).not.toBeNull()
    expect((capturedContext as Context | null)?.tools).toBeUndefined()
    const sys = (capturedContext as Context | null)?.systemPrompt ?? ''
    expect(sys).toContain('We are refactoring preview tabs.')
    expect(sys).toContain('export const answer = 42')
    expect(sys).not.toContain('TOP_SECRET')

    expect(events.filter((e) => e.type === 'delta').map((e) => e.delta)).toEqual([
      'The answer is ',
      '42.',
    ])
    const done = events.find((e) => e.type === 'done')
    expect(done?.type === 'done' ? done.text : null).toBe('The answer is 42.')
  })

  it('aborts an in-flight side question cleanly via abort(requestId)', async () => {
    let observedSignal: AbortSignal | undefined
    const runtime = {
      models: {
        getModel: () => fakeModel,
        streamSimple: (_m: Model<Api>, _ctx: Context, opts?: { signal?: AbortSignal }) => {
          observedSignal = opts?.signal
          return makeFakeStream(['part1', 'part2'], opts?.signal)
        },
      },
      chooseModel: vi.fn(),
    } as unknown as OpenPiModelsRuntime

    const service = createSideQuestionService({
      getModelsRuntime: async () => runtime,
      getActiveModelInfo: () => ({ provider: 'test-provider', modelId: 'test-model' }),
      getActiveCwd: () => null,
      getAgentDir: () => os.tmpdir(),
      getRecentTranscript: async () => [],
    })

    const events: SideQuestionEvent[] = []
    const promise = service.ask(
      { requestId: 'req-abort', question: 'Abort me', attachedFiles: [], history: [] },
      (ev) => {
        events.push(ev)
        if (ev.type === 'delta') service.abort('req-abort')
      }
    )
    await promise

    expect(observedSignal?.aborted).toBe(true)
    expect(events.some((e) => e.type === 'done')).toBe(true)
  })
})
