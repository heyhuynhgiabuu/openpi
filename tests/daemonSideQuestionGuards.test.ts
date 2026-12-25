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
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { SessionIndexStore } from '../server/session/sessionIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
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
    await sessionIndex.upsertDurableSession({
      path: 'durable://10',
      sessionId: 'durable-10',
      durableConversationId: 10,
      rootConversationId: 10,
      isBranchHead: true,
      cwd: ws,
      workspacePath: ws,
      title: 'Conv 10',
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    })

    const connected = new Set([1])
    let authGate: (() => void) | null = null
    const contexts: Context[] = []
    const streamSignals: AbortSignal[] = []
    const delivered: Array<{ type: string; requestId: string }> = []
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
        sendToDevice: (_id, _type, data) => {
          const ev = data as { type: string; requestId: string }
          delivered.push({ type: ev.type, requestId: ev.requestId })
        },
      },
      getDb: () => db,
    })
    const rpc = createRpcDispatcher({
      methods: new Map(controller.methods),
      isControlEnabled: () => true,
      resolveDeviceRole: async () => 'owner',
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
      await vi.waitFor(() =>
        expect(delivered.some((d) => d.requestId === 'dup' && d.type === 'done')).toBe(true)
      )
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

  it('skips streamSimple when aborted while getModelsRuntime is pending', async () => {
    const dataDir = makeTempDir('openpi-btw-data3-')
    const agentDir = makeTempDir('openpi-btw-agent3-')
    const db = await openNodeSqliteDatabase(':memory:')
    const sessionIndex = await SessionIndexStore.open(db)
    const streamSimple = vi.fn()
    let releaseRuntime: (() => void) | null = null
    const runtimePromise = new Promise<void>((resolve) => {
      releaseRuntime = resolve
    })
    const emitted: Array<{ type: string; requestId: string }> = []
    const controller = createDaemonSideQuestionController({
      dataDir,
      agentDir,
      sessionIndex,
      host: {
        getModelsRuntime: async () => {
          await runtimePromise
          return {
            models: { getModel: () => fakeModel, streamSimple },
            chooseModel: async () => ({ provider: fakeModel.provider, modelId: fakeModel.id }),
          }
        },
      } as unknown as DurableMainHost,
      hub: {
        hasGlobalDeviceClient: () => true,
        sendToDevice: (_id, _type, data) => {
          emitted.push(data as { type: string; requestId: string })
        },
      },
      getDb: () => db,
    })
    const rpc = createRpcDispatcher({
      methods: new Map(controller.methods),
      isControlEnabled: () => true,
      resolveDeviceRole: async () => 'owner',
    })
    try {
      expect(
        (
          await rpc.dispatch(
            'sideQuestion.ask',
            { requestId: 'early-abort', question: 'q' },
            { deviceId: 1 }
          )
        ).status
      ).toBe(200)
      expect(
        (await rpc.dispatch('sideQuestion.abort', { requestId: 'early-abort' }, { deviceId: 1 }))
          .status
      ).toBe(200)
      ;(releaseRuntime as unknown as () => void)()
      await vi.waitFor(() =>
        expect(emitted.some((e) => e.requestId === 'early-abort' && e.type === 'done')).toBe(true)
      )
      expect(streamSimple).not.toHaveBeenCalled()
    } finally {
      controller.close()
      await db.close()
    }
  })
})
