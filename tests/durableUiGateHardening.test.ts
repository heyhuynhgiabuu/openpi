import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import type { PendingUiGateSummary } from '../electron/pi/durable/multiHarnessTypes'
import { clearPending, interceptExtensionUi } from '../electron/remote/extensionUiBridge'
import { GateRegistry } from '../electron/remote/gates'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'

describe('durable UI gate P0 hardening (restart scope, resume without open, abort prune, no TTL)', () => {
  let rootDir = ''
  let dbPath = ''
  let wsA = ''
  let wsB = ''
  let outsideFile = ''

  beforeEach(() => {
    clearPending()
    rootDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-gate-hard-')))
    dbPath = path.join(rootDir, 'openpi.sqlite')
    wsA = path.join(rootDir, 'ws-a')
    wsB = path.join(rootDir, 'ws-b')
    fs.mkdirSync(wsA, { recursive: true })
    fs.mkdirSync(wsB, { recursive: true })
    outsideFile = path.join(rootDir, 'outside.txt')
  })

  afterEach(() => {
    vi.useRealTimers()
    clearPending()
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  it('prevents restart scope bypass when Conv B opens first, and wakes Conv A on resolveUiGate WITHOUT openConversation', async () => {
    const faux1 = fauxProvider()
    faux1.setResponses([
      fauxAssistantMessage(
        [fauxToolCall('write', { path: outsideFile, content: 'only-if-approved' }, { id: 'w1' })],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage([fauxText('done')]),
    ])
    const models1 = createModels()
    models1.setProvider(faux1.provider)
    const modelRef = { provider: faux1.getModel().provider, modelId: faux1.getModel().id }

    const db1 = await openUnifiedDatabase(dbPath)
    const h1 = await openMultiDurableHarness({
      storage: db1.storage,
      models: models1,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
    })
    const convA = await h1.createConversation({ cwd: wsA, model: modelRef })
    const convB = await h1.createConversation({ cwd: wsB, model: modelRef })
    void h1.prompt(convA.conversationId, 'write outside', 'req-scope-1').catch(() => undefined)
    await expect.poll(async () => (await h1.listPendingUiGates()).length).toBe(1)
    expect(fs.existsSync(outsideFile)).toBe(false)
    await h1.close()
    await db1.close()

    // Restart: open Conv B FIRST (leaving Conv A unopened -> workspaceOf(convA) is null!).
    const faux2 = fauxProvider()
    faux2.setResponses([fauxAssistantMessage([fauxText('conv-a-resumed')])])
    const models2 = createModels()
    models2.setProvider(faux2.provider)
    const rehydrated: PendingUiGateSummary[] = []
    const db2 = await openUnifiedDatabase(dbPath)
    const h2 = await openMultiDurableHarness({
      storage: db2.storage,
      models: models2,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
      onUiGateOpened: (g) => rehydrated.push(g),
    })
    try {
      expect(rehydrated).toHaveLength(1)
      const gate = rehydrated[0]
      if (!gate) throw new Error('expected rehydrated gate')

      // Opening Conv B calls harness.resume(); Conv A must stay parked via persisted AgentDoc.cwd!
      await h2.openConversation({ conversationId: convB.conversationId, cwd: wsB })
      await new Promise((r) => setTimeout(r, 150))
      expect(fs.existsSync(outsideFile)).toBe(false)
      expect(await h2.listPendingUiGates()).toHaveLength(1)

      // Now approve Conv A's gate WITHOUT calling openConversation(convA) or waitIdle()!
      const ok = await h2.resolveUiGate({ id: gate.gateId, confirmed: true })
      expect(ok).toBe(true)
      await expect.poll(() => fs.existsSync(outsideFile), { timeout: 5_000 }).toBe(true)
      expect(fs.readFileSync(outsideFile, 'utf8')).toBe('only-if-approved')
    } finally {
      await h2.close()
      await db2.close()
    }
  })

  it('prunes PendingUiGatesDoc and emits onGateClosed when parked conversation is aborted', async () => {
    const faux = fauxProvider()
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall('write', { path: outsideFile, content: 'aborted' }, { id: 'w2' })],
        { stopReason: 'toolUse' }
      ),
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const closed: PendingUiGateSummary[] = []
    const db = await openUnifiedDatabase(dbPath)
    const h = await openMultiDurableHarness({
      storage: db.storage,
      models,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
      onUiGateClosed: (g) => closed.push(g),
    })
    try {
      const conv = await h.createConversation({
        cwd: wsA,
        model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      })
      void h.prompt(conv.conversationId, 'write outside', 'req-abort-1').catch(() => undefined)
      await expect.poll(async () => (await h.listPendingUiGates()).length).toBe(1)

      await h.abort(conv.conversationId)
      await expect.poll(async () => (await h.listPendingUiGates()).length).toBe(0)
      expect(closed).toHaveLength(1)
      expect(fs.existsSync(outsideFile)).toBe(false)
    } finally {
      await h.close()
      await db.close()
    }
  })

  it('keeps durable gate:* alive past 15 minutes in GateRegistry + extensionUiBridge without auto-cancel', async () => {
    vi.useFakeTimers()
    const registry = new GateRegistry()
    const relayed: unknown[] = []
    const bridged = interceptExtensionUi({
      request: {
        id: 'gate:1:42:policy:call-1',
        method: 'confirm',
        title: 'Approve write',
        message: 'Allow outside write?',
      },
      openGate: (g) => registry.open({ kind: 'confirm', ...g }),
      settle: (g, approved) => registry.settleLocally(g.gate.id, { approved, via: 'desktop' }),
      withdraw: (g) => registry.withdraw(g.gate.id),
      relay: (res) => relayed.push(res),
    })
    expect(bridged).toBe(true)

    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(relayed).toEqual([])
    expect(registry.listPending()).toHaveLength(1)
  })
})
