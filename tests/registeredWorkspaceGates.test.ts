import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isWorkspaceRegistered } from '../daemon/rpc/registeredConversation'
import { openMultiDurableHarness } from '../server/pi/durable/multiHarness'
import { openUnifiedDatabase } from '../server/services/unifiedDb'
import { createDurableMainActivity } from '../server/session/durableMainActivity'
import type { DurableMainHostDeps } from '../server/session/durableMainTypes'
import { durableSessionPath } from '../server/session/durablePath'
import { SessionIndexStore } from '../server/session/sessionIndex'

vi.mock('../server/services/notificationHost', () => ({ showSystemNotification: vi.fn() }))

const cleanupFns: Array<() => Promise<void> | void> = []
afterEach(async () => {
  while (cleanupFns.length > 0) await cleanupFns.pop()?.()
})

function mkTmp(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  cleanupFns.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('registered-workspace durable gate replay and resolution', () => {
  it('blocks unregistered parked gates from replay, activity, resolveAsync, and rememberScope=always sibling wake', async () => {
    const root = mkTmp('coca-rw-gates-')
    const regWs = path.join(root, 'reg')
    const unregWs = path.join(root, 'unreg')
    const targetShared = path.join(root, 'outside-shared.txt')
    fs.mkdirSync(regWs, { recursive: true })
    fs.mkdirSync(unregWs, { recursive: true })

    const dbPath = path.join(root, 'coca.sqlite')
    const faux = fauxProvider()
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall('write', { path: targetShared, content: 'r' }, { id: 'w1' })],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage(
        [fauxToolCall('write', { path: targetShared, content: 'u' }, { id: 'w2' })],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage([{ type: 'text', text: 'done' }]),
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

    const db1 = await openUnifiedDatabase(dbPath)
    const idx1 = await SessionIndexStore.open(db1.db)
    await idx1.upsertWorkspace(regWs)
    const h1 = await openMultiDurableHarness({
      storage: db1.storage,
      models,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
      sandbox: 'off',
    })
    const cReg = await h1.createConversation({ cwd: regWs, model: modelRef })
    const cUnreg = await h1.createConversation({ cwd: unregWs, model: modelRef })
    const now = new Date().toISOString()
    for (const [id, cwd] of [
      [cReg.conversationId, regWs],
      [cUnreg.conversationId, unregWs],
    ] as const) {
      await idx1.upsertDurableSession({
        path: durableSessionPath(id),
        sessionId: `d-${id}`,
        cwd,
        workspacePath: cwd,
        title: `S${id}`,
        createdAt: now,
        updatedAt: now,
        durableConversationId: id,
        rootConversationId: id,
      })
    }
    void h1.prompt(cReg.conversationId, 'write reg', 'req-reg').catch(() => undefined)
    await expect.poll(async () => (await h1.listPendingUiGates()).length).toBe(1)
    void h1.prompt(cUnreg.conversationId, 'write unreg', 'req-unreg').catch(() => undefined)
    await expect.poll(async () => (await h1.listPendingUiGates()).length).toBe(2)
    const pendingBefore = await h1.listPendingUiGates()
    const regGate = pendingBefore.find((g) => g.conversationId === cReg.conversationId)
    const unregGate = pendingBefore.find((g) => g.conversationId === cUnreg.conversationId)
    if (!regGate || !unregGate) throw new Error('expected both gates parked')
    await h1.close()
    await db1.close()

    const db2 = await openUnifiedDatabase(dbPath)
    const idx2 = await SessionIndexStore.open(db2.db)
    const emitted: Array<{ type: string; id?: string; conversationId?: number }> = []
    let resolveHarness: (h: typeof h1) => void = () => undefined
    const harnessReady = new Promise<typeof h1>((r) => (resolveHarness = r))
    // SAFETY: test double supplies only the DurableMainHostDeps slices read by createDurableMainActivity.
    const hostDeps = {
      log: vi.fn(),
      isWorkspaceRegistered: (wsPath: string) => isWorkspaceRegistered(db2.db, wsPath),
    } as unknown as DurableMainHostDeps
    const activityHost = createDurableMainActivity({
      getHarness: () => harnessReady,
      sessionIndex: idx2,
      hostDeps,
      emitSidecarMessage: (msg) => {
        if (msg.type === 'extension_ui_request') {
          emitted.push({
            type: msg.type,
            id: msg.request.id,
            conversationId: msg.request.context?.conversationId,
          })
        }
        if (
          msg.type === 'session_event' &&
          (msg.event.type === 'ui_prompt_start' || msg.event.type === 'ui_prompt_end')
        ) {
          emitted.push({
            type: msg.event.type,
            id: String(msg.event.id),
            conversationId: Number(msg.event.conversationId),
          })
        }
      },
    })
    const h2 = await openMultiDurableHarness({
      storage: db2.storage,
      models,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
      sandbox: 'off',
      isGateConversationAllowed: activityHost.isGateConversationAllowed,
      onUiGateOpened: (g) => activityHost.uiGate.onDurableGateOpened(g),
      onUiGateClosed: (g) => activityHost.uiGate.onDurableGateClosed(g),
    })
    resolveHarness(h2)
    cleanupFns.push(async () => {
      await activityHost.close()
      await h2.close()
      await db2.close()
    })

    await h2.replayPendingUiGates()
    await vi.waitFor(() =>
      expect(
        emitted.some((e) => e.id === regGate.gateId && e.type === 'extension_ui_request')
      ).toBe(true)
    )
    await new Promise((r) => setTimeout(r, 30))
    expect(emitted.some((e) => e.id === unregGate.gateId)).toBe(false)
    expect(activityHost.snapshot().some((e) => e.conversationId === cUnreg.conversationId)).toBe(
      false
    )

    expect(await activityHost.uiGate.resolveAsync({ id: unregGate.gateId, confirmed: true })).toBe(
      false
    )
    expect(
      await activityHost.uiGate.resolveAsync({
        id: regGate.gateId,
        confirmed: true,
        rememberScope: 'always',
      })
    ).toBe(true)
    const remaining = await h2.listPendingUiGates()
    expect(remaining.map((g) => g.gateId)).toContain(unregGate.gateId)
    expect(activityHost.snapshot().some((e) => e.conversationId === cUnreg.conversationId)).toBe(
      false
    )
  })
})
