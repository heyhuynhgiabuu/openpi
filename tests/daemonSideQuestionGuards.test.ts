import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
} from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { createDaemonSideQuestionController } from '../daemon/rpc/sideQuestionMethods'
import type { DurableMainHost } from '../electron/session/durableMainTypes'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

const fakeModel: Model<'openai-completions'> = {
  id: 'test-model',
  name: 'Test',
  provider: 'test-provider',
  api: 'openai-completions',
  baseUrl: 'https://example.invalid',
  reasoning: false,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4096,
}

function makeEmptyAssistant(): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: '' }],
    api: fakeModel.api,
    provider: fakeModel.provider,
    model: fakeModel.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  }
}

describe('daemon sideQuestion race & attachment guards', () => {
  it('re-checks SSE after async auth, protects replaced requestId tokens, and guards attachment size/binary/truncation', async () => {
    const dataDir = makeTempDir('openpi-btw-data2-')
    const agentDir = makeTempDir('openpi-btw-agent2-')
    const ws = makeTempDir('openpi-btw-ws2-')
    writeFileSync(path.join(ws, 'big.txt'), 'a'.repeat(520 * 1024))
    writeFileSync(path.join(ws, 'bin.txt'), 'hello\0world')
    writeFileSync(path.join(ws, 'long.txt'), 'x'.repeat(30 * 1024))
    const db = await openNodeSqliteDatabase(':memory:')
    const sessionIndex = await SessionIndexStore.open(db)
    await sessionIndex.upsertWorkspace(ws)

    const connected = new Set([1])
    let authGate: (() => void) | null = null
    const contexts: Context[] = []
    const streamSignals: AbortSignal[] = []
    const controller = createDaemonSideQuestionController({
      dataDir,
      agentDir,
      sessionIndex,
      host: {
        getModelsRuntime: async () => ({
          models: {
            getModel: () => fakeModel,
            streamSimple: (_m: Model<Api>, ctx: Context, opts?: { signal?: AbortSignal }) => {
              contexts.push(ctx)
              if (opts?.signal) streamSignals.push(opts.signal)
              const stream = createAssistantMessageEventStream()
              opts?.signal?.addEventListener('abort', () => {
                const done = makeEmptyAssistant()
                stream.push({ type: 'done', reason: 'stop', message: done })
                stream.end(done)
              })
              return stream
            },
          },
          chooseModel: async () => ({ provider: fakeModel.provider, modelId: fakeModel.id }),
        }),
        isConversationAuthorized: async () => {
          await new Promise<void>((resolve) => {
            authGate = resolve
          })
          return true
        },
        openConversationMeta: async () => ({
          cwd: ws,
          model: { provider: 'test-provider', id: 'test-model' },
        }),
        getSessionHistoryPage: async () => ({ messages: [] }),
      } as unknown as DurableMainHost,
      hub: {
        hasGlobalDeviceClient: (id) => connected.has(id),
        sendToDevice: () => undefined,
      },
      getDb: () => db,
    })
    const rpc = createRpcDispatcher({
      methods: new Map(controller.methods),
      isControlEnabled: () => true,
    })

    try {
      const pendingAsk = rpc.dispatch(
        'sideQuestion.ask',
        { requestId: 'late', question: 'q', conversationId: 10 },
        { deviceId: 1 }
      )
      await vi.waitFor(() => expect(authGate).not.toBeNull())
      connected.delete(1)
      ;(authGate as unknown as () => void)()
      expect((await pendingAsk).status).toBe(409)
      expect(contexts.length).toBe(0)

      connected.add(1)
      await rpc.dispatch(
        'sideQuestion.ask',
        {
          requestId: 'dup',
          question: 'first',
          cwd: ws,
          attachedFiles: ['big.txt', 'bin.txt', 'long.txt'],
        },
        { deviceId: 1 }
      )
      await vi.waitFor(() => expect(streamSignals.length).toBe(1))
      await rpc.dispatch(
        'sideQuestion.ask',
        { requestId: 'dup', question: 'second', cwd: ws },
        { deviceId: 1 }
      )
      await vi.waitFor(() => expect(streamSignals.length).toBe(2))
      expect(streamSignals[0]?.aborted).toBe(true)
      expect(contexts[0]?.systemPrompt).not.toContain('hello\0world')
      expect(contexts[0]?.systemPrompt).not.toContain('a'.repeat(100))
      expect(contexts[0]?.systemPrompt).toContain('…(truncated)')

      controller.dropDevice(1)
      expect(streamSignals[1]?.aborted).toBe(true)
    } finally {
      controller.close()
      await db.close()
    }
  })
})
