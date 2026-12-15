import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { describe, expect, it, vi } from 'vitest'
import { createHarnessPermissionController } from '../electron/pi/durable/multiHarnessPermissions'
import type { BrowserOriginPolicy } from '../electron/services/browser/browserAgentBridge'
import { createMainExtensionUiGate } from '../electron/session/durableMainUiGate'

describe('durableHardeningGates — browser child mode propagation & volatile ask attribution', () => {
  it('updates browserAgentBridge effectiveModeSync for child subagents when parent downgrades (P1-4)', async () => {
    const policies: BrowserOriginPolicy[] = []
    const ctrl = createHarnessPermissionController({
      getHarness: () => null,
      ctx: BACKGROUND_CONTEXT,
    })
    // SAFETY: minimal BrowserAgentBridge stub exercising setOriginPolicy wiring.
    ctrl.attachBrowserBridge({
      setOriginPolicy: (p: BrowserOriginPolicy) => {
        policies.push(p)
      },
    } as never)
    ctrl.syncFromPolicyDoc(42, { rootConversationId: 10, modeOverride: 'yolo' })
    expect(policies[0]?.isAllowed(42, 'https://example.com')).toBe(true)
    await ctrl.setConversationPermissionMode(10, 'strict', false)
    expect(policies[0]?.isAllowed(42, 'https://example.com')).toBe(false)
  })

  it('enriches volatile ask() requests with resolveGateContext attribution (P2-7)', async () => {
    const emitted: Array<{ type: string; request?: { context?: unknown } }> = []
    const gate = createMainExtensionUiGate({
      emitSidecarMessage: (msg) => {
        if (msg.type === 'extension_ui_request') {
          emitted.push({ type: msg.type, request: msg.request })
        }
      },
      log: () => {},
      resolveGateContext: async (id) => ({
        conversationId: id,
        workspaceName: 'openpi',
        sessionTitle: 'Volatile Ask',
      }),
    })
    const promise = gate.ask(
      { id: 'v1', method: 'confirm', title: 'Allow?', message: 'Proceed' },
      undefined,
      7
    )
    await vi.waitFor(() => {
      expect(emitted.length).toBeGreaterThan(0)
    })
    expect(emitted[0]?.request?.context).toEqual({
      conversationId: 7,
      workspaceName: 'openpi',
      sessionTitle: 'Volatile Ask',
    })
    gate.resolve({ id: 'v1', confirmed: true })
    await expect(promise).resolves.toEqual({ id: 'v1', confirmed: true })
  })
})
