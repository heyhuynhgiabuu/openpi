/**
 * Agent inbox pin test: switching the active conversation must NOT abort the
 * previous conversation's run — attachActiveConversation only stops the old
 * foreground event stream, while the tracker keeps its own subscription, so
 * the background run still reports and lands as `unreviewed`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MultiDurableHarness } from '../electron/pi/durable/multiHarnessTypes'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../electron/session/durableMainHost'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import type { ActivityEntry } from '../src/lib/ipc'
import { showSystemNotification } from '../electron/services/notificationHost'

const fake: {
  harness: {
    listeners: Map<number, Set<(event: Record<string, unknown>) => void>>
    aborts: number[]
    harness: MultiDurableHarness
  } | null
} = vi.hoisted(() => ({ harness: null }))

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  },
}))

vi.mock('../electron/services/notificationHost', () => ({
  showSystemNotification: vi.fn(),
}))

vi.mock('../electron/session/durableMainLifecycle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/session/durableMainLifecycle')>()
  return {
    ...actual,
    runDurableStartupMigrations: async () => undefined,
    openMainModelsRuntime: async () => {
      const faux = fauxProvider({ models: [{ id: 'faux-base', reasoning: false }] })
      const models = createModels()
      models.setProvider(faux.provider)
      const primary = faux.getModel('faux-base')
      if (!primary) throw new Error('missing primary faux model')
      return {
        models,
        chooseModel: async () => ({
          provider: primary.provider,
          modelId: primary.id,
          model: primary,
        }),
        getProviders: async () => [],
        setApiKey: async () => undefined,
        removeApiKey: async () => undefined,
        reload: async () => undefined,
        diagnostics: () => [],
      }
    },
    openMainMultiHarness: async () => {
      const listeners = new Map<number, Set<(event: Record<string, unknown>) => void>>()
      const aborts: number[] = []
      const owned = new Set<number>()
      let nextId = 0
      const harness = {
        createConversation: async ({ cwd }: { cwd: string }) => {
          const conversationId = ++nextId
          owned.add(conversationId)
          return { conversationId, cwd }
        },
        openConversation: async ({
          conversationId,
          cwd,
        }: {
          conversationId: number
          cwd: string
        }) => {
          owned.add(conversationId)
          return { conversationId, cwd }
        },
        hasConversation: (id: number) => owned.has(id),
        listOpenConversationIds: () => [...owned],
        subscribeEvents: async (id: number, cb: (event: Record<string, unknown>) => void) => {
          let set = listeners.get(id)
          if (!set) listeners.set(id, (set = new Set()))
          set.add(cb)
          return async () => {
            set.delete(cb)
          }
        },
        abort: async (id: number) => {
          aborts.push(id)
        },
        agentState: async () => ({ thinkingLevel: null }),
        stats: async () => ({
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cost: 0,
          messageCount: 0,
          lastAssistantText: null,
          contextTokens: null,
          sessionName: null,
          firstUserText: null,
        }),
        prompt: async () => ({ queued: false }),
      }
      // SAFETY: the fake covers only the harness methods the inbox path calls;
      // the test pins that coverage — any other call would throw TypeError.
      const typed = harness as unknown as MultiDurableHarness
      fake.harness = { listeners, aborts, harness: typed }
      return typed
    },
  }
})

describe('DurableMainHost agent inbox', () => {
  let rootDir = ''
  let unified: UnifiedDatabase | null = null
  let host: DurableMainHost | null = null
  const pushed: ActivityEntry[] = []

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-inbox-'))
    pushed.length = 0
    vi.mocked(showSystemNotification).mockClear()
  })

  afterEach(async () => {
    await host?.close().catch(() => undefined)
    await unified?.close().catch(() => undefined)
    host = null
    unified = null
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  const openHost = async () => {
    unified = await openUnifiedDatabase(path.join(rootDir, 'openpi.sqlite'))
    const index = await SessionIndexStore.open(unified.db)
    host = createDurableMainHost({
      unifiedDb: unified,
      sessionIndex: index,
      getAgentDir: () => path.join(rootDir, 'agent'),
      emitSidecarMessage: () => undefined,
      emitLoginEvent: () => undefined,
      onActivityUpdate: (entry) => pushed.push(entry),
      log: () => undefined,
    })
    return host
  }

  const emit = (conversationId: number, event: Record<string, unknown>) => {
    const listeners = fake.harness?.listeners.get(conversationId)
    if (!listeners) throw new Error(`no subscription for conversation ${conversationId}`)
    for (const cb of listeners) cb(event)
  }

  it('switching sessions does not abort the previous run; background events still flow', async () => {
    const h = await openHost()
    const ws1 = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'ws1-')))
    const ws2 = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'ws2-')))

    const first = await h.startSession(ws1)
    const second = await h.startSession(ws2)
    const firstConv = Number(first.sessionFile?.replace('durable://', ''))
    const secondConv = Number(second.sessionFile?.replace('durable://', ''))
    expect(firstConv).not.toBe(secondConv)

    // The switch attached a new foreground stream but aborted nothing.
    expect(fake.harness?.aborts).toEqual([])

    // Both conversations carry a tracker subscription; the background one
    // keeps receiving events after the switch.
    await vi.waitFor(() => {
      expect(fake.harness?.listeners.get(firstConv)?.size ?? 0).toBeGreaterThan(0)
    })
    emit(firstConv, { type: 'agent_start' })
    emit(firstConv, { type: 'agent_settled' })

    const snap = h.activitySnapshot()
    expect(snap.find((e) => e.conversationId === firstConv)?.status).toBe('unreviewed')
    expect(snap.find((e) => e.conversationId === secondConv)?.status).toBe('idle')
    expect(pushed.at(-1)).toMatchObject({ conversationId: firstConv, status: 'unreviewed' })
    expect(showSystemNotification).toHaveBeenCalledTimes(1)
    expect(vi.mocked(showSystemNotification).mock.calls[0]?.[0]).toBe('notifyAgentStatus')
  })
})
