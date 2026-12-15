import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SidecarMessage } from '../electron/pi/hostProtocol'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../electron/session/durableMainHost'
import { SessionIndexStore } from '../electron/session/sessionIndex'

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
  }
})

describe('DurableMainHost commandChain serialization & immediate abort bypass', () => {
  let rootDir = ''
  let dbPath = ''
  let agentDir = ''
  let workspace = ''
  let unified: UnifiedDatabase | null = null
  let host: DurableMainHost | null = null

  async function openHost() {
    const db = await openUnifiedDatabase(dbPath)
    const index = await SessionIndexStore.open(db.db)
    const h = createDurableMainHost({
      unifiedDb: db,
      sessionIndex: index,
      getAgentDir: () => agentDir,
      emitSidecarMessage: () => undefined,
      emitLoginEvent: () => undefined,
      log: () => undefined,
    })
    return { unified: db, host: h }
  }

  beforeEach(() => {
    rootDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-cmd-abort-')))
    dbPath = path.join(rootDir, 'openpi.sqlite')
    agentDir = path.join(rootDir, 'agent')
    workspace = path.join(rootDir, 'ws')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.mkdirSync(workspace, { recursive: true })
  })

  afterEach(async () => {
    await host?.close().catch(() => undefined)
    await unified?.close().catch(() => undefined)
    host = null
    unified = null
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  it('serializes requestCommand through commandChain with sendCommand and survives rejected requests', async () => {
    const opened = await openHost()
    unified = opened.unified
    host = opened.host
    await host.startSession(workspace)

    host.sendCommand({ type: 'set_session_name', name: 'Serialized Chain Title' })
    const info = await host.requestCommand<
      Extract<SidecarMessage, { type: 'session_info_result' }>
    >({
      type: 'get_session_info',
      requestId: 'req-serialized-info',
    })
    expect(info.info.sessionName).toBe('Serialized Chain Title')

    await expect(
      host.requestCommand({
        type: 'unknown_command_for_test' as never,
        requestId: 'req-bad',
      })
    ).rejects.toThrow(/Unsupported durable command/)

    const afterError = await host.requestCommand<
      Extract<SidecarMessage, { type: 'session_info_result' }>
    >({
      type: 'get_session_info',
      requestId: 'req-after-err',
    })
    expect(afterError.info.sessionName).toBe('Serialized Chain Title')
  })

  it('dispatches abort immediately outside commandChain without blocking behind a slow execute_bash', async () => {
    const opened = await openHost()
    unified = opened.unified
    host = opened.host
    await host.startSession(workspace)

    const slowBash = host.requestCommand<Extract<SidecarMessage, { type: 'bash_result' }>>({
      type: 'execute_bash',
      requestId: 'req-slow-bash',
      command: `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 3000)"`,
      excludeFromContext: true,
    })
    // Give execute_bash a tick to start, then send abort — must NOT queue behind slow bash.
    await new Promise((r) => setTimeout(r, 80))
    const t0 = Date.now()
    const accepted = host.sendCommand({ type: 'abort' })
    expect(accepted).toBe(true)
    expect(Date.now() - t0).toBeLessThan(200)
    await slowBash.catch(() => undefined)
  })
})
