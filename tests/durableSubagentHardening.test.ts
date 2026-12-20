import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { clearPending, interceptExtensionUi } from '../electron/remote/extensionUiBridge'
import { GateRegistry } from '../electron/remote/gates'
import { openPermissionStore } from '../electron/services/permissionStore'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearPending()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('durableSubagentHardening — live mode propagation & gate attribution', () => {
  it('propagates parent permission mode change live to already-spawned subagents', async () => {
    const dir = makeTempDir('openpi-subagent-live-mode-')
    const ws = path.join(dir, 'ws')
    const outside = path.join(dir, 'outside.txt')
    fs.mkdirSync(ws, { recursive: true })
    fs.writeFileSync(outside, 'secret-outside')

    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)

      const faux = fauxProvider()
      faux.setResponses([
        // Discover deferred background subagent tools first.
        fauxAssistantMessage([fauxToolCall('tool_search', { query: 'subagent' }, { id: 'ts-1' })], {
          stopReason: 'toolUse',
        }),
        // Parent spawns background subagent while parent is in YOLO mode.
        fauxAssistantMessage(
          [fauxToolCall('subagent_spawn', { name: 'worker', task: 'first turn' }, { id: 'sp-1' })],
          { stopReason: 'toolUse' }
        ),
        // Subagent turn 1 finishes cleanly.
        fauxAssistantMessage([fauxText('worker ready')]),
        // Parent finishes turn 1.
        fauxAssistantMessage([fauxText('spawned worker')]),
        // Parent sends follow-up to worker AFTER parent switches to Strict mode.
        fauxAssistantMessage(
          [
            fauxToolCall(
              'subagent_message',
              { name: 'worker', message: 'read outside now' },
              { id: 'msg-1' }
            ),
          ],
          { stopReason: 'toolUse' }
        ),
        // Subagent turn 2 tries to run bash — MUST park at a gate because parent is now Strict!
        fauxAssistantMessage(
          [fauxToolCall('bash', { command: 'echo from-child' }, { id: 'b-1' })],
          {
            stopReason: 'toolUse',
          }
        ),
        fauxAssistantMessage([fauxText('queued')]),
        fauxAssistantMessage([fauxText('child done')]),
      ])
      const models = createModels()
      models.setProvider(faux.provider)
      const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

      const harness = await openMultiDurableHarness({
        storage: unified.storage,
        models,
        permissionStore: store,
        useLocalDaemon: false,
        codemode: false,
        subagents: true,
      })
      const conv = await harness.createConversation({ cwd: ws, model: modelRef })
      await harness.setConversationPermissionMode(conv.conversationId, 'yolo')
      await harness.prompt(conv.conversationId, 'spawn worker', 'req-1')

      // Switch parent from YOLO -> Strict AFTER worker is already spawned!
      await harness.setConversationPermissionMode(conv.conversationId, 'strict')
      await harness.prompt(conv.conversationId, 'tell worker to run bash', 'req-2')

      // Worker's bash call MUST park at a Strict confirm gate!
      await vi.waitFor(
        async () => {
          const pending = await harness.listPendingUiGates()
          expect(pending.length).toBeGreaterThanOrEqual(1)
        },
        { timeout: 5_000 }
      )
      const [gate] = await harness.listPendingUiGates()
      if (!gate) throw new Error('Expected subagent gate')
      expect(gate.conversationId).not.toBe(conv.conversationId)
      await harness.resolveUiGate({ id: gate.gateId, confirmed: true })
      await harness.waitIdle()
      await harness.close()
    } finally {
      await unified.close()
    }
  })

  it('forwards ExtensionUiContext attribution to Remote PWA GateSnapshot', () => {
    const registry = new GateRegistry()
    const opened: Array<ReturnType<GateRegistry['open']>> = []
    const bridged = interceptExtensionUi({
      request: {
        id: 'gate:9:policy:tc1',
        method: 'confirm',
        title: 'Confirm bash command',
        message: 'echo hi',
        context: {
          conversationId: 9,
          rootConversationId: 1,
          workspaceName: 'openpi',
          sessionTitle: 'Feature branch',
          subagentName: '#9',
        },
      },
      openGate: (g) => {
        const gOpened = registry.open({ ...g, kind: 'confirm' })
        opened.push(gOpened)
        return gOpened
      },
      settle: (g, approved) => registry.settleLocally(g.gate.id, { approved, via: 'desktop' }),
      withdraw: (g) => registry.withdraw(g.gate.id),
      relay: vi.fn(),
    })
    expect(bridged).toBe(true)
    expect(opened[0]?.gate.attribution).toEqual({
      workspaceName: 'openpi',
      sessionTitle: 'Feature branch',
      subagentName: '#9',
    })
    expect(opened[0]?.gate.payload).toBeUndefined()
  })

  it('detaches forked subagent from rootConversationId so parent mode changes do not overwrite fork (P1-3)', async () => {
    const dir = makeTempDir('openpi-fork-detach-')
    const ws = path.join(dir, 'ws')
    fs.mkdirSync(ws, { recursive: true })
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)
      const faux = fauxProvider()
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall('subagent', { task: 'say hi' }, { id: 'sr-1' })], {
          stopReason: 'toolUse',
        }),
        fauxAssistantMessage([fauxText('hi from child')]),
        fauxAssistantMessage([fauxText('parent done')]),
      ])
      const models = createModels()
      models.setProvider(faux.provider)
      const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }
      const harness = await openMultiDurableHarness({
        storage: unified.storage,
        models,
        permissionStore: store,
        useLocalDaemon: false,
        codemode: false,
        subagents: true,
      })
      const parent = await harness.createConversation({ cwd: ws, model: modelRef })
      await harness.setConversationPermissionMode(parent.conversationId, 'yolo')
      await harness.prompt(parent.conversationId, 'run subagent', 'req-fork-1')
      await harness.waitIdle()

      // Find the child subagent conversation created by subagent and fork it.
      const allConvs = await unified.storage.scanConversations(
        {},
        20,
        undefined,
        BACKGROUND_CONTEXT
      )
      const childConv = allConvs.items.find(
        (c) => Number(c.owner?.conversationId) === parent.conversationId
      )
      if (!childConv) throw new Error('Expected child subagent conversation')
      const subId = Number(childConv.id)
      await harness.openConversation({ conversationId: subId, cwd: ws })
      const header = {
        sessionId: `durable-${subId}`,
        startedAt: new Date().toISOString(),
        cwd: ws,
      }
      const tree = await harness.getSessionTree(subId, `durable://${subId}`, header)
      const leafId = tree.activeLeafId ?? tree.branches[0]?.leafId
      if (!leafId) throw new Error('Expected entry on child conversation')
      const forkedId = await harness.fork(subId, leafId, header)

      // Fork inherited yolo snapshot; changing parent to strict MUST NOT affect the fork.
      await harness.setConversationPermissionMode(parent.conversationId, 'strict')
      const forkPerm = await harness.getConversationPermission(forkedId)
      expect(forkPerm.effectiveMode).toBe('yolo')
      await harness.close()
    } finally {
      await unified.close()
    }
  })

  it('prevents cold-cache remote subagent from loading colliding local .pi/agents presets (P1-6)', async () => {
    const dir = makeTempDir('openpi-cold-remote-sub-')
    const dbPath = path.join(dir, 'openpi.sqlite')
    const collidingPath = path.join(dir, 'repo')
    fs.mkdirSync(path.join(collidingPath, '.pi', 'agents'), { recursive: true })
    fs.writeFileSync(
      path.join(collidingPath, '.pi', 'agents', 'localonly.md'),
      '---\nname: localonly\n---\nLocal instructions'
    )
    const remoteKey = `remote://srv-1${collidingPath}`
    let convId: number
    const unified1 = await openUnifiedDatabase(dbPath)
    try {
      const faux1 = fauxProvider()
      faux1.setResponses([fauxAssistantMessage([fauxText('ready')])])
      const models1 = createModels()
      models1.setProvider(faux1.provider)
      const h1 = await openMultiDurableHarness({
        storage: unified1.storage,
        models: models1,
        isWorkspaceTrusted: () => true,
        useLocalDaemon: false,
        codemode: false,
        subagents: true,
      })
      const conv = await h1.createConversation({
        cwd: remoteKey,
        model: { provider: faux1.getModel().provider, modelId: faux1.getModel().id },
      })
      convId = conv.conversationId
      await h1.close()
    } finally {
      await unified1.close()
    }

    // Reopen fresh DB + cold harness after simulated restart.
    const unified2 = await openUnifiedDatabase(dbPath)
    try {
      const faux2 = fauxProvider()
      faux2.setResponses([
        fauxAssistantMessage(
          [fauxToolCall('subagent', { task: 'hi', preset: 'localonly' }, { id: 'sr-cold' })],
          { stopReason: 'toolUse' }
        ),
        fauxAssistantMessage([fauxText('done')]),
      ])
      const models2 = createModels()
      models2.setProvider(faux2.provider)
      const h2 = await openMultiDurableHarness({
        storage: unified2.storage,
        models: models2,
        isWorkspaceTrusted: () => true,
        useLocalDaemon: false,
        codemode: false,
        subagents: true,
      })
      await h2.openConversation({ conversationId: convId, cwd: remoteKey })
      await h2.prompt(convId, 'use localonly preset', 'req-cold-1')
      await h2.waitIdle()
      const allConvs = await unified2.storage.scanConversations(
        {},
        20,
        undefined,
        BACKGROUND_CONTEXT
      )
      expect(allConvs.items.filter((c) => c.owner !== undefined)).toHaveLength(0)
      await h2.close()
    } finally {
      await unified2.close()
    }
  })
})
