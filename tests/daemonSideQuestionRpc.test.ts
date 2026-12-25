import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
import { SessionIndexStore } from '../server/session/sessionIndex'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import type { SideQuestionEvent } from '../src/lib/ipc'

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

function makeAssistant(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: fakeModel.api,
    provider: fakeModel.provider,
    model: fakeModel.id,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  }
}

describe('daemon sideQuestion RPC & device isolation', () => {
  it('enforces mutate access, SSE presence, device-scoped delivery, requestId namespacing, and authoritative cwd', async () => {
    const dataDir = makeTempDir('openpi-btw-data-')
    const agentDir = makeTempDir('openpi-btw-agent-')
    const wsA = makeTempDir('openpi-btw-wsa-')
    const wsB = makeTempDir('openpi-btw-wsb-')
    const outsideDir = makeTempDir('openpi-btw-out-')
    writeFileSync(path.join(wsA, 'safe.txt'), 'SAFE_WSA')
    writeFileSync(path.join(wsB, 'other.txt'), 'SECRET_WSB')
    writeFileSync(path.join(outsideDir, 'leak.txt'), 'OUTSIDE_SECRET')
    symlinkSync(path.join(outsideDir, 'leak.txt'), path.join(wsA, 'sym.txt'))

    const db = await openNodeSqliteDatabase(':memory:')
    await db.exec('PRAGMA foreign_keys = ON')
    const sessionIndex = await SessionIndexStore.open(db)
    await sessionIndex.upsertWorkspace(wsA)
    await sessionIndex.upsertWorkspace(wsB)
    await sessionIndex.upsertDurableSession({
      path: 'durable://10',
      sessionId: 'durable-10',
      durableConversationId: 10,
      rootConversationId: 10,
      isBranchHead: true,
      cwd: wsA,
      workspacePath: wsA,
      title: 'Conv 10',
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    })

    const captured: Context[] = []
    const firstStream: { release: (() => void) | null } = { release: null }
    const signals: AbortSignal[] = []
    const streamSimple = vi.fn((_m: Model<Api>, ctx: Context, opts?: { signal?: AbortSignal }) => {
      captured.push(ctx)
      if (opts?.signal) signals.push(opts.signal)
      const stream = createAssistantMessageEventStream()
      const idx = signals.length
      if (idx === 1 || idx === 3) {
        if (idx === 1) {
          firstStream.release = () => {
            stream.push({
              type: 'text_delta',
              contentIndex: 0,
              delta: 'hello-1',
              partial: makeAssistant('hello-1'),
            })
            const done = makeAssistant('hello-1')
            stream.push({ type: 'done', reason: 'stop', message: done })
            stream.end(done)
          }
        }
        opts?.signal?.addEventListener('abort', () => {
          const done = makeAssistant('')
          stream.push({ type: 'done', reason: 'stop', message: done })
          stream.end(done)
        })
      } else {
        queueMicrotask(() => {
          stream.push({
            type: 'text_delta',
            contentIndex: 0,
            delta: 'hello-2',
            partial: makeAssistant('hello-2'),
          })
          const done = makeAssistant('hello-2')
          stream.push({ type: 'done', reason: 'stop', message: done })
          stream.end(done)
        })
      }
      return stream
    })

    const delivered: Array<{ deviceId: number; type: string; data: SideQuestionEvent }> = []
    const connected = new Set<number>([1, 2])
    const hub = {
      hasGlobalDeviceClient: (id: number) => connected.has(id),
      sendToDevice: (deviceId: number, type: string, data: unknown) => {
        delivered.push({ deviceId, type, data: data as SideQuestionEvent })
      },
    }
    const fakeHost = {
      getModelsRuntime: async () => ({
        models: { getModel: () => fakeModel, streamSimple },
        chooseModel: async () => ({ provider: fakeModel.provider, modelId: fakeModel.id }),
      }),
      isConversationAuthorized: async (id: number) => id === 10,
      openConversationMeta: async () => ({
        cwd: wsA,
        model: { provider: 'test-provider', id: 'test-model' },
      }),
      getSessionHistoryPage: async () => ({
        messages: [{ role: 'user', text: 'conv10 question' }],
      }),
    }

    let controlEnabled = false
    const controller = createDaemonSideQuestionController({
      dataDir,
      agentDir,
      sessionIndex,
      // SAFETY: fake host implements the methods invoked by `createDaemonSideQuestionController`.
      host: fakeHost as unknown as DurableMainHost,
      hub,
      getDb: () => db,
    })
    const rpc = createRpcDispatcher({
      methods: new Map(controller.methods),
      isControlEnabled: () => controlEnabled,
      resolveDeviceRole: async () => 'owner',
    })

    try {
      // Blocked while control disabled.
      expect(
        (
          await rpc.dispatch(
            'sideQuestion.ask',
            { requestId: 'same', question: 'q' },
            { deviceId: 1 }
          )
        ).status
      ).toBe(403)

      controlEnabled = true

      // Device 3 has no global SSE client.
      expect(
        (
          await rpc.dispatch(
            'sideQuestion.ask',
            { requestId: 'same', question: 'q' },
            { deviceId: 3 }
          )
        ).status
      ).toBe(409)

      // Unauthorized conversationId -> 404, unauthorized cwd -> 403.
      expect(
        (
          await rpc.dispatch(
            'sideQuestion.ask',
            { requestId: 'unauth-conv', question: 'q', conversationId: 999 },
            { deviceId: 1 }
          )
        ).status
      ).toBe(404)
      expect(
        (
          await rpc.dispatch(
            'sideQuestion.ask',
            { requestId: 'unauth-cwd', question: 'q', cwd: outsideDir },
            { deviceId: 1 }
          )
        ).status
      ).toBe(403)

      // Device 1 asks with conversationId=10 (wsA) but tries passing cwd=wsB + symlink attachment.
      const res1 = await rpc.dispatch(
        'sideQuestion.ask',
        {
          requestId: 'same',
          question: 'check files',
          conversationId: 10,
          cwd: wsB,
          attachedFiles: ['safe.txt', 'other.txt', 'sym.txt'],
        },
        { deviceId: 1 }
      )
      expect(res1.status).toBe(200)

      // Device 2 sends the EXACT SAME requestId — must NOT abort Device 1!
      const res2 = await rpc.dispatch(
        'sideQuestion.ask',
        { requestId: 'same', question: 'device 2 q', cwd: wsB },
        { deviceId: 2 }
      )
      expect(res2.status).toBe(200)

      await vi.waitFor(() => expect(captured.length).toBe(2))
      expect(signals[0]?.aborted).toBe(false)
      expect(captured[0]?.systemPrompt).toContain('conv10 question')
      expect(captured[0]?.systemPrompt).toContain('SAFE_WSA')
      expect(captured[0]?.systemPrompt).not.toContain('SECRET_WSB')
      expect(captured[0]?.systemPrompt).not.toContain('OUTSIDE_SECRET')

      // Device 2 aborting 'same' must NOT abort Device 1.
      await rpc.dispatch('sideQuestion.abort', { requestId: 'same' }, { deviceId: 2 })
      expect(signals[0]?.aborted).toBe(false)

      firstStream.release?.()
      await vi.waitFor(() => {
        expect(delivered.some((d) => d.deviceId === 1 && d.data.type === 'done')).toBe(true)
        expect(delivered.some((d) => d.deviceId === 2 && d.data.type === 'done')).toBe(true)
      })
      const dev1Events = delivered.filter((d) => d.deviceId === 1)
      const dev2Events = delivered.filter((d) => d.deviceId === 2)
      expect(dev1Events.every((d) => d.type === 'side_question_event')).toBe(true)
      expect(dev1Events.some((d) => d.data.type === 'delta' && d.data.delta === 'hello-1')).toBe(
        true
      )
      expect(dev2Events.some((d) => d.data.type === 'delta' && d.data.delta === 'hello-2')).toBe(
        true
      )
      expect(dev2Events.some((d) => d.data.type === 'delta' && d.data.delta === 'hello-1')).toBe(
        false
      )

      // Device revocation aborts in-flight request for that device.
      const res3 = await rpc.dispatch(
        'sideQuestion.ask',
        { requestId: 'revoked-req', question: 'long', conversationId: 10 },
        { deviceId: 1 }
      )
      expect(res3.status).toBe(200)
      await vi.waitFor(() => expect(signals.length).toBe(3))
      controller.dropDevice(1)
      expect(signals[2]?.aborted).toBe(true)
    } finally {
      controller.close()
      await db.close()
    }
  })
})
