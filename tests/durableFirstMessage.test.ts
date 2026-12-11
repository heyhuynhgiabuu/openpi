import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SidecarMessage } from '../electron/pi/hostProtocol'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../electron/session/durableMainHost'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const state: { faux: ReturnType<typeof fauxProvider> | null } = vi.hoisted(() => ({ faux: null }))

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  },
}))

vi.mock('../electron/session/durableMainLifecycle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/session/durableMainLifecycle')>()
  return {
    ...actual,
    openMainModelsRuntime: async () => {
      const faux = fauxProvider({ models: [{ id: 'faux-base', reasoning: false }] })
      state.faux = faux
      const models = createModels()
      models.setProvider(faux.provider)
      const primary = faux.getModel('faux-base')
      if (!primary) throw new Error('missing faux model')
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
  }
})

describe('durable first_message', () => {
  let rootDir: string
  let unified: UnifiedDatabase | null = null
  let sessionIndex: SessionIndexStore | null = null
  let host: DurableMainHost | null = null
  let emitted: SidecarMessage[] = []

  beforeEach(async () => {
    emitted = []
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-first-message-'))
    const agentDir = path.join(rootDir, 'agent')
    fs.mkdirSync(agentDir, { recursive: true })
    unified = await openUnifiedDatabase(path.join(rootDir, 'openpi.sqlite'))
    sessionIndex = await SessionIndexStore.open(unified.db)
    host = createDurableMainHost({
      unifiedDb: unified,
      sessionIndex,
      getAgentDir: () => agentDir,
      emitSidecarMessage: (msg) => emitted.push(msg),
      emitLoginEvent: () => undefined,
      log: () => undefined,
    })
  })

  afterEach(async () => {
    await host?.close().catch(() => undefined)
    await unified?.close().catch(() => undefined)
    host = null
    sessionIndex = null
    unified = null
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  async function promptAndWait(text: string, endsBefore: number): Promise<void> {
    state.faux?.setResponses([fauxAssistantMessage('ok')])
    host?.sendCommand({ type: 'prompt', text })
    await vi.waitFor(
      () => {
        const ends = emitted.filter(
          (m) => m.type === 'session_event' && m.event.type === 'agent_end'
        )
        expect(ends.length).toBeGreaterThan(endsBefore)
      },
      { timeout: 10_000 }
    )
    // agent_end triggers the row sync without awaiting it; wait until this turn's sync has landed
    // (each turn adds a user and an assistant message).
    await vi.waitFor(async () => {
      const rows = await unified?.db.all<{ message_count: number }>(
        'select message_count from sessions'
      )
      expect(rows?.[0]?.message_count ?? 0).toBeGreaterThanOrEqual((endsBefore + 1) * 2)
    })
  }

  it('records the first user message so search finds a durable session by it', async () => {
    if (!host || !sessionIndex) throw new Error('host not opened')
    const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'ws-')))
    const ready = await host.startSession(workspace)

    await promptAndWait('find me by the violet giraffe', 0)
    await promptAndWait('a later message about teapots', 1)

    const hits = await sessionIndex.listSessions({ query: 'violet giraffe' })
    expect(hits.map((s) => s.path)).toEqual([ready.sessionFile])
    expect(hits[0]?.firstMessage).toBe('find me by the violet giraffe')
    expect(await sessionIndex.listSessions({ query: 'teapots' })).toEqual([])
  })

  it('keeps the first non-empty first_message across later syncs', async () => {
    if (!sessionIndex) throw new Error('index not opened')
    const row = {
      path: 'durable://99',
      sessionId: 'durable-99',
      cwd: rootDir,
      title: 'Untitled session',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      durableConversationId: 99,
      rootConversationId: 99,
    }
    await sessionIndex.upsertDurableSession({ ...row, firstMessage: '' })
    await sessionIndex.upsertDurableSession({ ...row, firstMessage: 'the real first message' })
    // Later syncs: a blank one, then one whose context starts after a compaction.
    await sessionIndex.upsertDurableSession({ ...row, firstMessage: '' })
    await sessionIndex.upsertDurableSession({ ...row, firstMessage: 'a later message' })
    const rows = await unified?.db.all<{ first_message: string }>(
      'select first_message from sessions where path = ?',
      'durable://99'
    )
    expect(rows).toEqual([{ first_message: 'the real first message' }])
  })
})
