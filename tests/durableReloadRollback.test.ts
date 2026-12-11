import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SidecarMessage } from '../electron/pi/hostProtocol'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../electron/session/durableMainHost'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const state: { faux: ReturnType<typeof fauxProvider> | null; failNextAttach: boolean } = vi.hoisted(
  () => ({ faux: null, failNextAttach: false })
)

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  },
}))

vi.mock('../electron/session/durableMainAttach', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/session/durableMainAttach')>()
  return {
    ...actual,
    buildAttachedConversationState: async (
      ...args: Parameters<typeof actual.buildAttachedConversationState>
    ) => {
      if (state.failNextAttach) {
        state.failNextAttach = false
        throw new Error('attach build failed')
      }
      return actual.buildAttachedConversationState(...args)
    },
  }
})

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

describe('durable reload failure', () => {
  let rootDir: string
  let unified: UnifiedDatabase | null = null
  let host: DurableMainHost | null = null
  let emitted: SidecarMessage[] = []

  beforeEach(async () => {
    state.failNextAttach = false
    emitted = []
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-reload-'))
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

  it('keeps the current session streaming events after a failed reload', async () => {
    if (!host) throw new Error('host not opened')
    const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'ws-')))
    await host.startSession(workspace)

    state.failNextAttach = true
    await expect(
      host.requestCommand({ type: 'reload_session', requestId: 'reload-1' })
    ).rejects.toThrow('attach build failed')

    state.faux?.setResponses([fauxAssistantMessage('still streaming')])
    host.sendCommand({ type: 'prompt', text: 'are you there?' })
    await vi.waitFor(
      () =>
        expect(
          emitted.some((m) => m.type === 'session_event' && m.event.type === 'agent_end')
        ).toBe(true),
      { timeout: 10_000 }
    )
  })
})
