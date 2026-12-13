/**
 * browserAgentBridge.ts — main-side control lock for agent-driven browser
 * control. At most one durable conversation controls the guest view at a
 * time; the lock is keyed by conversationId, released at run end or by the
 * user's Stop affordance (which releases the agent's CDP session but does
 * not abort the run). Per-conversation origin grants (see agentPolicy.ts)
 * live here and are cleared on release. Renderer is notified through the
 * BROWSER_AGENT_STATE push channel.
 */
import type { BrowserAgentState } from '../../../src/lib/ipc'
import type { BrowserViewController } from './browserView'

export interface BrowserAgentBridgeDeps {
  getController: () => BrowserViewController | null
  emit: (state: BrowserAgentState) => void
}

export type AcquireControlResult = { type: 'ok' } | { type: 'blocked'; reason: string }

export interface BrowserAgentBridge {
  acquireControl(conversationId: number): AcquireControlResult
  releaseControl(who: number | 'user-stop'): void
  isAgentControlling(): boolean
  controllingConversationId(): number | null
  controller(): BrowserViewController | null
  /** Lazily-created per-conversation origin grant set (cleared on release). */
  grantsFor(conversationId: number): Set<string>
}

export function createBrowserAgentBridge(deps: BrowserAgentBridgeDeps): BrowserAgentBridge {
  let controlling: number | null = null
  const grants = new Map<number, Set<string>>()

  const state = (): BrowserAgentState =>
    controlling === null
      ? { controlling: false }
      : { controlling: true, conversationId: controlling }

  return {
    acquireControl(conversationId) {
      if (controlling === null || controlling === conversationId) {
        const first = controlling === null
        controlling = conversationId
        if (first) deps.emit(state())
        return { type: 'ok' }
      }
      return {
        type: 'blocked',
        reason: `Another conversation (${controlling}) is controlling the browser`,
      }
    },
    releaseControl(who) {
      if (controlling === null) return
      if (who !== 'user-stop' && who !== controlling) return
      const released = controlling
      controlling = null
      grants.delete(released)
      // Stop releases the debugger too — the user should never be left with a
      // hidden agent session still attached to the guest page.
      deps.getController()?.cdp().releaseOwner('agent', 'user stopped the agent')
      deps.emit(state())
    },
    isAgentControlling() {
      return controlling !== null
    },
    controllingConversationId() {
      return controlling
    },
    controller() {
      return deps.getController()
    },
    grantsFor(conversationId) {
      let set = grants.get(conversationId)
      if (!set) grants.set(conversationId, (set = new Set()))
      return set
    },
  }
}
