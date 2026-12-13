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
import { z } from 'zod'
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

describe('DurableMainHost command integration', () => {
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
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-main-cmds-'))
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
    // The aborted tool's process tree is killed asynchronously (pi-durable runs `taskkill /T`),
    // so on a slow Windows runner it can hold the workspace past the retries. A temp dir left
    // behind there is harmless; failing the run over it is not. Elsewhere it must still delete.
    try {
      fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch (err) {
      const code = err instanceof Error && 'code' in err ? err.code : undefined
      const busy = code === 'EBUSY' || code === 'EPERM' || code === 'ENOTEMPTY'
      if (!(process.platform === 'win32' && busy)) throw err
    }
  })

  it('verifies execute_bash, set_model, set_thinking, reload_session, compact, abort, and navigate_tree across reopen', async () => {
    const first = await openHost()
    unified = first.unified
    host = first.host

    const ready = await host.startSession(workspace)
    expect(ready.runtime).toBe('durable')
    expect(ready.model?.id).toBe('faux-base')
    const faux = fauxHolder.faux
    if (!faux || !fauxHolder.reasoningModelId) throw new Error('faux provider not initialized')

    // 1. execute_bash
    const bashRes = await host.requestCommand<Extract<SidecarMessage, { type: 'bash_result' }>>({
      type: 'execute_bash',
      requestId: 'req-bash',
      command: 'echo DURABLE_MAIN_BASH_OK',
    })
    expect(bashRes.result).toMatchObject({
      exitCode: 0,
      output: expect.stringContaining('DURABLE_MAIN_BASH_OK'),
    })

    // 2. set_model -> switch to reasoning model + set_thinking -> 'low'
    host.sendCommand({
      type: 'set_model',
      provider: faux.provider.id,
      modelId: fauxHolder.reasoningModelId,
    })
    host.sendCommand({ type: 'set_thinking', level: 'low' })
    await vi.waitFor(() => {
      expect(
        emitted.some((m) => m.type === 'session_event' && m.event.type === 'model_changed')
      ).toBe(true)
      expect(
        emitted.some((m) => m.type === 'session_event' && m.event.type === 'thinking_changed')
      ).toBe(true)
    })

    // Verify settings.json persisted both defaults.
    const settingsSchema = z.object({
      defaultModel: z.string().optional(),
      defaultThinkingLevel: z.string().optional(),
    })
    const savedSettings = settingsSchema.parse(
      JSON.parse(fs.readFileSync(path.join(agentDir, 'settings.json'), 'utf8'))
    )
    expect(savedSettings.defaultModel).toBe('faux-reason')
    expect(savedSettings.defaultThinkingLevel).toBe('low')

    // 3. reload_session reflects the updated model and thinkingLevel.
    const reloaded = await host.requestCommand<Extract<SidecarMessage, { type: 'session_ready' }>>({
      type: 'reload_session',
      requestId: 'req-reload',
    })
    expect(reloaded.payload.sessionFile).toBe(ready.sessionFile)
    expect(reloaded.payload.model?.id).toBe('faux-reason')
    expect(reloaded.payload.thinkingLevel).toBe('low')

    // 4. Two large turns so compact exceeds keepRecentTokens and actually compacts.
    const bigBlock = 'history '.repeat(12_000)
    const firstPrompt = 'First question'
    faux.setResponses([
      fauxAssistantMessage(`Turn one ${bigBlock}`),
      fauxAssistantMessage(`Turn two ${bigBlock}`),
      fauxAssistantMessage('Compacted summary'),
    ])
    const waitAgentEnds = (targetCount: number) =>
      vi.waitFor(
        () => {
          const count = emitted.filter(
            (m) => m.type === 'session_event' && m.event.type === 'agent_end'
          ).length
          expect(count).toBeGreaterThanOrEqual(targetCount)
        },
        { timeout: 10_000 }
      )

    host.sendCommand({ type: 'prompt', text: firstPrompt })
    await waitAgentEnds(1)
    host.sendCommand({ type: 'prompt', text: 'Second question' })
    await waitAgentEnds(2)

    // 5. compact actually produces a compaction entry in the conversation tree.
    const compacted = await host.requestCommand<
      Extract<SidecarMessage, { type: 'compact_result' }>
    >({
      type: 'compact',
      requestId: 'req-compact',
    })
    expect(compacted.type).toBe('compact_result')
    const convId = parseDurableSessionPath(ready.sessionFile ?? '')
    expect(convId).not.toBeNull()
    const tree = await host.getSessionTree(convId ?? 0)
    expect(tree.branches.some((b) => b.nodes.some((n) => n.type === 'compaction'))).toBe(true)

    // 6. abort cancels an active in-flight tool run rather than letting it complete normally.
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall('bash', { command: 'node -e "setTimeout(() => {}, 15000)"' })],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage('should never finish'),
    ])
    host.sendCommand({ type: 'prompt', text: 'Third question to abort' })
    await vi.waitFor(
      () => {
        expect(
          emitted.some((m) => m.type === 'session_event' && m.event.type === 'tool_execution_start')
        ).toBe(true)
      },
      { timeout: 10_000 }
    )
    const abortStart = Date.now()
    host.sendCommand({ type: 'abort' })
    await waitAgentEnds(3)
    expect(Date.now() - abortStart).toBeLessThan(10_000)
    expect(
      emitted.some(
        (m) =>
          m.type === 'session_event' &&
          m.event.type === 'message_end' &&
          JSON.stringify(m.event).includes('should never finish')
      )
    ).toBe(false)

    // 7. navigate_tree to the first user entry & verify branch head persists across host reopen.
    const firstUser = tree.branches[0]?.nodes.find((n) => n.type === 'message' && n.role === 'user')
    expect(firstUser).toBeTruthy()
    const navRes = await host.requestCommand<
      Extract<SidecarMessage, { type: 'navigate_tree_result' }>
    >({
      type: 'navigate_tree',
      requestId: 'req-nav',
      entryId: firstUser?.id ?? '',
    })
    expect(navRes.result.cancelled).toBe(false)
    expect(navRes.result.editorText).toBe(firstPrompt)

    const readyAfterNav = emitted.filter(
      (m): m is Extract<SidecarMessage, { type: 'session_ready' }> => m.type === 'session_ready'
    )
    const switchedSessionFile = readyAfterNav.at(-1)?.payload.sessionFile
    expect(switchedSessionFile).toBeTruthy()
    expect(switchedSessionFile).not.toBe(ready.sessionFile)

    await host.close()
    await unified.close()
    host = null
    unified = null

    const second = await openHost()
    unified = second.unified
    host = second.host
    const sessions = await second.index.listSessions({ workspacePath: workspace })
    expect(sessions.some((s) => s.path === switchedSessionFile)).toBe(true)
    expect(sessions.some((s) => s.path === ready.sessionFile)).toBe(false)
    const reopened = await host.startSession(workspace, {
      sessionFile: switchedSessionFile ?? undefined,
    })
    expect(reopened.sessionFile).toBe(switchedSessionFile)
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
        fauxAssistantMessage(
          [fauxToolCall('subagent_spawn', { name: 'researcher', task: 'check files' })],
          { stopReason: 'toolUse' }
        ),
        fauxAssistantMessage('child finished'),
        fauxAssistantMessage('parent done'),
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
          ).toBe(2)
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
