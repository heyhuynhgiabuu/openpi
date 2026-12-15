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
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import type { PendingUiGateSummary } from '../electron/pi/durable/multiHarnessTypes'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'

/**
 * Verifies durable `parkAtGate` (`beforeTool` returning `{ sleep: { signals } }`):
 * 1. Pending UI approvals persist in `PendingUiGatesDoc` (temp SQLite store).
 * 2. Closing and reopening the harness (simulated app restart) rehydrates the pending gate.
 * 3. Delivering `UiGateResponseSignal` via `resolveUiGate` wakes the sleeping tool task.
 * 4. Denying the gate blocks the tool call cleanly.
 * 5. `pi-images` (`createNodePiImages`) initializes via `getImageProcessor()`.
 */

describe('durable parkAtGate UI approval across restart & pi-images', () => {
  let rootDir = ''
  let dbPath = ''
  let workspace = ''
  let outsideFile = ''

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-park-gate-'))
    dbPath = path.join(rootDir, 'openpi.sqlite')
    workspace = path.join(rootDir, 'ws')
    fs.mkdirSync(workspace, { recursive: true })
    outsideFile = path.join(rootDir, 'outside-target.txt')
  })

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  it('parks a scope-protected write, survives simulated restart, and completes on approve signal', async () => {
    const faux1 = fauxProvider()
    faux1.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall(
            'write',
            { path: outsideFile, content: 'approved-after-restart' },
            { id: 'w1' }
          ),
        ],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage([fauxText('write finished')]),
    ])
    const models1 = createModels()
    models1.setProvider(faux1.provider)
    const modelRef = { provider: faux1.getModel().provider, modelId: faux1.getModel().id }

    const opened1: PendingUiGateSummary[] = []
    let db1: UnifiedDatabase | null = await openUnifiedDatabase(dbPath)
    let harness1 = await openMultiDurableHarness({
      storage: db1.storage,
      models: models1,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
      onUiGateOpened: (gate) => opened1.push(gate),
    })

    // Verify pi-images initializes cleanly without Photon.
    const imageProcessor = await harness1.getImageProcessor()
    expect(imageProcessor).toBeDefined()

    const created = await harness1.createConversation({ cwd: workspace, model: modelRef })
    // Start the prompt; it will park at the scope gate before writing outside workspace.
    const firstPrompt = harness1.prompt(created.conversationId, 'write outside file', 'req-park-1')
    // Suppress unhandled rejection when harness1 closes mid-sleep (simulated restart).
    void firstPrompt.catch(() => undefined)

    await expect
      .poll(async () => (await harness1.listPendingUiGates()).length, { timeout: 5_000 })
      .toBe(1)
    expect(opened1).toHaveLength(1)
    expect(opened1[0]?.request.method).toBe('confirm')
    expect(fs.existsSync(outsideFile)).toBe(false)

    // Simulated app restart: close harness1 + db1 without resolving the gate.
    await harness1.close()
    await db1.close()
    db1 = null

    // Reopen fresh harness2 on the SAME temp SQLite store.
    const faux2 = fauxProvider()
    faux2.setResponses([fauxAssistantMessage([fauxText('resumed-and-done')])])
    const models2 = createModels()
    models2.setProvider(faux2.provider)

    const rehydrated: PendingUiGateSummary[] = []
    const closedGates: PendingUiGateSummary[] = []
    const db2 = await openUnifiedDatabase(dbPath)
    const harness2 = await openMultiDurableHarness({
      storage: db2.storage,
      models: models2,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
      onUiGateOpened: (gate) => rehydrated.push(gate),
      onUiGateClosed: (gate) => closedGates.push(gate),
    })
    try {
      expect(rehydrated).toHaveLength(1)
      const gate = rehydrated[0]
      if (!gate) throw new Error('expected rehydrated gate')
      expect(gate.conversationId).toBe(created.conversationId)

      await harness2.openConversation({ conversationId: created.conversationId, cwd: workspace })
      const delivered = await harness2.resolveUiGate({ id: gate.gateId, confirmed: true })
      expect(delivered).toBe(true)
      expect(closedGates.map((g) => g.gateId)).toContain(gate.gateId)

      await harness2.waitIdle()
      expect(fs.readFileSync(outsideFile, 'utf8')).toBe('approved-after-restart')
      expect(await harness2.listPendingUiGates()).toEqual([])
    } finally {
      await harness2.close()
      await db2.close()
    }
  })

  it('blocks the tool call when a parked gate is denied via signal', async () => {
    const faux = fauxProvider()
    let seenToolResult = ''
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall('write', { path: outsideFile, content: 'should-not-write' }, { id: 'w2' })],
        { stopReason: 'toolUse' }
      ),
      (ctx) => {
        seenToolResult = JSON.stringify(ctx)
        return fauxAssistantMessage([fauxText('blocked-ack')])
      },
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const db = await openUnifiedDatabase(dbPath)
    const harness = await openMultiDurableHarness({
      storage: db.storage,
      models,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
    })
    try {
      const created = await harness.createConversation({
        cwd: workspace,
        model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      })
      const run = harness.prompt(created.conversationId, 'write outside', 'req-deny-1')
      await expect
        .poll(async () => (await harness.listPendingUiGates()).length, { timeout: 5_000 })
        .toBe(1)
      const [gate] = await harness.listPendingUiGates()
      if (!gate) throw new Error('expected pending gate')
      await harness.resolveUiGate({ id: gate.gateId, confirmed: false })
      const settled = await run
      expect(settled.status).toBe('done')
      expect(fs.existsSync(outsideFile)).toBe(false)
      expect(seenToolResult).toContain('confirmation denied')
    } finally {
      await harness.close()
      await db.close()
    }
  })
})
