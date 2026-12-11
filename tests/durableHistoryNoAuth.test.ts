import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../electron/session/durableMainHost'
import { parseDurableSessionPath } from '../electron/session/durablePath'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const auth = vi.hoisted(() => ({ signedIn: true }))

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
      if (!primary) throw new Error('missing faux model')
      return {
        models,
        // Signed out: no provider has credentials, so there is no model to choose.
        chooseModel: async () =>
          auth.signedIn
            ? { provider: primary.provider, modelId: primary.id, model: primary }
            : undefined,
        getProviders: async () => [],
        setApiKey: async () => undefined,
        removeApiKey: async () => undefined,
        reload: async () => undefined,
        diagnostics: () => [],
      }
    },
  }
})

describe('durable history without credentials', () => {
  let rootDir: string
  let dbPath: string
  let agentDir: string
  let workspace: string
  let unified: UnifiedDatabase | null = null
  let host: DurableMainHost | null = null

  async function openHost(): Promise<DurableMainHost> {
    await host?.close().catch(() => undefined)
    await unified?.close().catch(() => undefined)
    unified = await openUnifiedDatabase(dbPath)
    host = createDurableMainHost({
      unifiedDb: unified,
      sessionIndex: await SessionIndexStore.open(unified.db),
      getAgentDir: () => agentDir,
      emitSidecarMessage: () => undefined,
      emitLoginEvent: () => undefined,
      log: () => undefined,
    })
    return host
  }

  beforeEach(() => {
    auth.signedIn = true
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-no-auth-'))
    dbPath = path.join(rootDir, 'openpi.sqlite')
    agentDir = path.join(rootDir, 'agent')
    workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'ws-')))
    fs.mkdirSync(agentDir, { recursive: true })
  })

  afterEach(async () => {
    await host?.close().catch(() => undefined)
    await unified?.close().catch(() => undefined)
    host = null
    unified = null
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  it('reopens a stored session and its history after signing out', async () => {
    const created = await (await openHost()).startSession(workspace)
    const sessionFile = created.sessionFile ?? ''
    const conversationId = parseDurableSessionPath(sessionFile)
    if (conversationId === null) throw new Error(`not a durable session: ${sessionFile}`)

    auth.signedIn = false
    const restarted = await openHost()
    const reopened = await restarted.startSession(workspace, { sessionFile })

    expect(reopened.sessionFile).toBe(sessionFile)
    await expect(restarted.getSessionHistoryPage(conversationId)).resolves.toBeDefined()
  })

  it('still refuses to create a new session while signed out', async () => {
    auth.signedIn = false
    await expect((await openHost()).startSession(workspace)).rejects.toThrow(
      /no model has credentials/
    )
  })
})
