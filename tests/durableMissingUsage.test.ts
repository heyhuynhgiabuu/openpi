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

function writeJsonl(filePath: string, cwd: string): void {
  const lines = [
    { type: 'session', version: 3, id: 'sess-no-usage', timestamp: '2026-01-01T00:00:00Z', cwd },
    {
      type: 'message',
      id: 'm1',
      parentId: null,
      timestamp: '2026-01-01T00:00:01Z',
      message: { role: 'user', content: 'hello from an old file' },
    },
    {
      type: 'message',
      id: 'm2',
      parentId: 'm1',
      timestamp: '2026-01-01T00:00:02Z',
      // An older or hand-edited file: the assistant message carries no usage.
      message: { role: 'assistant', content: [{ type: 'text', text: 'hi back' }] },
    },
  ]
  fs.writeFileSync(filePath, lines.map((line) => JSON.stringify(line)).join('\n'), 'utf-8')
}

describe('durable session imported without usage', () => {
  let rootDir: string
  let unified: UnifiedDatabase | null = null
  let host: DurableMainHost | null = null
  let emitted: SidecarMessage[] = []

  beforeEach(async () => {
    emitted = []
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-no-usage-'))
    const agentDir = path.join(rootDir, 'agent')
    fs.mkdirSync(agentDir, { recursive: true })
    unified = await openUnifiedDatabase(path.join(rootDir, 'openpi.sqlite'))
    host = createDurableMainHost({
      unifiedDb: unified,
      sessionIndex: await SessionIndexStore.open(unified.db),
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
    unified = null
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  it('opens, reports stats and continues the conversation', async () => {
    if (!host) throw new Error('host not opened')
    const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'ws-')))
    const jsonl = path.join(rootDir, 'no-usage.jsonl')
    writeJsonl(jsonl, workspace)

    const ready = await host.startSession(workspace, { sessionFile: jsonl })
    expect(ready.sessionFile).toMatch(/^durable:\/\//)
    const stats = await host.requestCommand<Extract<SidecarMessage, { type: 'stats_result' }>>({
      type: 'get_stats',
      requestId: 'stats-1',
    })
    expect(stats.type).toBe('stats_result')
    // The imported reply has zero usage, so the context fill is unknown, not a number or a throw.
    expect(stats.stats.contextTokens).toBeNull()

    state.faux?.setResponses([fauxAssistantMessage('continuing')])
    host.sendCommand({ type: 'prompt', text: 'and now?' })
    await vi.waitFor(
      () =>
        expect(
          emitted.some((m) => m.type === 'session_event' && m.event.type === 'agent_end')
        ).toBe(true),
      { timeout: 10_000 }
    )
    // A faulted run also ends with agent_end; the fault itself arrives as an extension_error event.
    const faults = emitted.filter(
      (m) =>
        m.type === 'session_error' ||
        m.type === 'error' ||
        (m.type === 'session_event' && m.event.type === 'extension_error')
    )
    expect(faults).toEqual([])
    // The faux reply was consumed: the model was actually called for the new prompt.
    expect(state.faux?.getPendingResponseCount()).toBe(0)
  })
})
