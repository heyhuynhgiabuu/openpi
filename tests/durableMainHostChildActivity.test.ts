import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SidecarMessage } from '../electron/pi/hostProtocol'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../electron/session/durableMainHost'
import { durableSessionPath, parseDurableSessionPath } from '../electron/session/durablePath'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { createConversationViewClient } from '../src/lib/conversationViewClient'

const fauxHolder: {
  faux: ReturnType<typeof fauxProvider> | null
  reasoningModelId: string | null
} = vi.hoisted(() => ({ faux: null, reasoningModelId: null }))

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
      const faux = fauxProvider({
        models: [
          { id: 'faux-base', reasoning: false },
          { id: 'faux-reason', reasoning: true },
        ],
      })
      fauxHolder.faux = faux
      fauxHolder.reasoningModelId = 'faux-reason'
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

describe('DurableMainHost child activity', () => {
  let rootDir: string
  let dbPath: string
  let agentDir: string
  let workspace: string
  let unified: UnifiedDatabase | null = null
  let host: DurableMainHost | null = null
  let emitted: SidecarMessage[] = []

  const openHost = async (): Promise<{
    unified: UnifiedDatabase
    index: SessionIndexStore
    host: DurableMainHost
  }> => {
    const db = await openUnifiedDatabase(dbPath)
    const index = await SessionIndexStore.open(db.db)
    const h = createDurableMainHost({
      unifiedDb: db,
      sessionIndex: index,
      getAgentDir: () => agentDir,
      emitSidecarMessage: (msg) => emitted.push(msg),
      emitLoginEvent: () => undefined,
      log: () => undefined,
    })
    return { unified: db, index, host: h }
  }

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-child-activity-'))
    dbPath = path.join(rootDir, 'openpi.sqlite')
    agentDir = path.join(rootDir, 'agent')
    workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'ws-')))
    fs.mkdirSync(agentDir, { recursive: true })
    emitted = []
  })

  afterEach(async () => {
    await host?.close().catch(() => undefined)
    await unified?.close().catch(() => undefined)
    host = null
    unified = null
    fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it(
    'attaching a subagent child keeps activity rooted at the parent conversation',
    { timeout: 60_000 },
    async () => {
      const first = await openHost()
      unified = first.unified
      host = first.host
      const ready = await host.startSession(workspace)
      const parentId = parseDurableSessionPath(ready.sessionFile ?? '')
      if (parentId === null) throw new Error('no durable id in sessionFile')
      const faux = fauxHolder.faux
      if (!faux) throw new Error('faux provider not initialized')

      const viewClient = createConversationViewClient()
      let latestSubagentIds: number[] = []
      const stopView = await host.subscribeActiveConversationView((patch) => {
        const view = viewClient.apply(patch)
        latestSubagentIds = view.subagents.flatMap((s) => s.childConversationIds)
      })

      faux.setResponses([
        fauxAssistantMessage([fauxToolCall('tool_search', { query: 'subagent' })], {
          stopReason: 'toolUse',
        }),
        fauxAssistantMessage(
          [fauxToolCall('subagent_spawn', { name: 'researcher', task: 'check files' })],
          { stopReason: 'toolUse' }
        ),
        fauxAssistantMessage('child finished'),
        fauxAssistantMessage('parent done'),
        fauxAssistantMessage('parent acknowledged background child completion'),
      ])
      host.sendCommand({ type: 'prompt', text: 'spawn researcher' })
      const childId = await vi.waitFor(
        () => {
          const id = latestSubagentIds[0]
          expect(id).toBeDefined()
          return id
        },
        { timeout: 15_000 }
      )
      if (childId === undefined) throw new Error('no child conversation id')

      // Let run 1 settle while viewed before prompting again.
      await vi.waitFor(
        () => {
          expect(host?.activitySnapshot().find((e) => e.conversationId === parentId)?.status).toBe(
            'idle'
          )
        },
        { timeout: 15_000 }
      )

      // Run 2: a delayed response keeps the run in flight long enough to detach
      // before it settles, so the root lands as 'unreviewed'.
      const startsBeforeRun2 = emitted.filter(
        (m) => m.type === 'session_event' && m.event.type === 'agent_start'
      ).length
      faux.appendResponses([
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 1_500))
          return fauxAssistantMessage('second turn')
        },
      ])
      host.sendCommand({ type: 'prompt', text: 'again' })
      await vi.waitFor(
        () => {
          expect(
            emitted.filter((m) => m.type === 'session_event' && m.event.type === 'agent_start')
              .length
          ).toBeGreaterThan(startsBeforeRun2)
        },
        { timeout: 15_000 }
      )
      await host.detachForeground()
      await vi.waitFor(
        () => {
          expect(host?.activitySnapshot().find((e) => e.conversationId === parentId)?.status).toBe(
            'unreviewed'
          )
        },
        { timeout: 15_000 }
      )

      // Opening the child (as the UI's subagent Open action does) must not admit
      // a durable://<child> row — only the root entry, now viewed → idle.
      await host.startSession(workspace, { sessionFile: durableSessionPath(childId) })
      const entries = host.activitySnapshot()
      expect(entries.map((e) => e.conversationId)).toEqual([parentId])
      expect(entries.every((e) => e.sessionPath === durableSessionPath(parentId))).toBe(true)
      expect(entries.find((e) => e.conversationId === parentId)?.status).toBe('idle')
      await stopView?.().catch(() => undefined)
    }
  )
})
