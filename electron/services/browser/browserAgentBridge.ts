/**
 * browserAgentBridge.ts — main-side control lock for agent-driven browser
 * control. At most one durable conversation controls the guest view at a
 * time; the lock is keyed by conversationId, released at run end (`endRun`)
 * or by the user's Stop affordance (`releaseControl('user-stop')` — which
 * also marks the conversation stopped so it cannot re-seize control for the
 * rest of that run; `endRun` clears the mark). Per-conversation origin
 * grants (see agentPolicy.ts) live here and are cleared on release.
 *
 * While the agent controls, guest navigations are re-checked through
 * `agentNavigationCheck` — registered with browserSession's guards by the
 * IPC layer — and blocked attempts are recorded as notes for the next tool
 * result. Renderer is notified through the BROWSER_AGENT_STATE push channel.
 */
import type { BrowserAgentState } from '../../../src/lib/ipc'
import { checkAgentNavigation } from './agentPolicy'
import type { BrowserViewController } from './browserView'

export interface BrowserAgentBridgeDeps {
  getController: () => BrowserViewController | null
  emit: (state: BrowserAgentState) => void
}

export type AcquireControlResult = { type: 'ok' } | { type: 'blocked'; reason: string }

/** Guest-navigation verdict consulted while (or not) the agent holds control. */
export type AgentNavCheckResult = { type: 'allow' } | { type: 'block'; reason: string }

export interface BrowserOriginPolicy {
  isAllowed(conversationId: number, origin: string): boolean
  isDenied(conversationId: number, origin: string): boolean
  requiresAsk?(conversationId: number, origin: string): boolean
}

export interface BrowserAgentBridge {
  acquireControl(conversationId: number): AcquireControlResult
  releaseControl(who: number | 'user-stop'): void
  /** Run settled: release any held control and clear the stopped mark. */
  endRun(conversationId: number): void
  isAgentControlling(): boolean
  /** Current control state — also pushed on change via BROWSER_AGENT_STATE. */
  state(): BrowserAgentState
  controllingConversationId(): number | null
  controller(): BrowserViewController | null
  /** Lazily-created per-conversation origin grant set (persists across turns of the conversation). */
  grantsFor(conversationId: number): Set<string>
  /** Attach synchronous origin policy (global browser_url rules + YOLO mode). */
  setOriginPolicy?(policy: BrowserOriginPolicy | null): void
  /**
   * One-shot origin allowance covering an in-flight "Allow once" navigation:
   * the redirect guard honors same-origin hops until `finishNav` (or release).
   */
  allowOnceNav(conversationId: number, origin: string): void
  /** Ends a pending allow-once navigation window (finish/fail/timeout). */
  finishNav(conversationId: number): void
  /**
   * Re-check a guest navigation while the agent controls (wired into
   * browserSession's will-navigate/will-redirect/will-frame-navigate guards).
   * Not controlling → allow (defer to the normal user-navigation policy).
   */
  agentNavigationCheck(url: string): AgentNavCheckResult
  /** Blocked-navigation notes recorded for a conversation; drains the queue. */
  drainNavNotes(conversationId: number): string[]
}

export function createBrowserAgentBridge(deps: BrowserAgentBridgeDeps): BrowserAgentBridge {
  let controlling: number | null = null
  let originPolicy: BrowserOriginPolicy | null = null
  const grants = new Map<number, Set<string>>()
  const pendingNav = new Map<number, string>()
  const stopped = new Set<number>()
  const navNotes = new Map<number, string[]>()

  const state = (): BrowserAgentState =>
    controlling === null ? { type: 'idle' } : { type: 'controlling', conversationId: controlling }

  const note = (text: string) => {
    if (controlling === null) return
    let list = navNotes.get(controlling)
    if (!list) navNotes.set(controlling, (list = []))
    if (list.length < 20) list.push(text)
  }

  const release = (cdpReason: string) => {
    if (controlling === null) return
    const released = controlling
    controlling = null
    grants.delete(released)
    pendingNav.delete(released)
    // The debugger never outlives control — a hidden agent session must not
    // stay attached to the guest page.
    deps.getController()?.cdp().releaseOwner('agent', cdpReason)
    deps.emit(state())
  }

  return {
    acquireControl(conversationId) {
      if (stopped.has(conversationId)) {
        return {
          type: 'blocked',
          reason: 'The user stopped browser control for this run',
        }
      }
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
      if (who === 'user-stop') stopped.add(controlling)
      release(who === 'user-stop' ? 'user stopped the agent' : 'browser control released')
    },
    endRun(conversationId) {
      stopped.delete(conversationId)
      navNotes.delete(conversationId)
      pendingNav.delete(conversationId)
      if (controlling === conversationId) release('agent run ended')
    },
    isAgentControlling() {
      return controlling !== null
    },
    state,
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
    setOriginPolicy(policy) {
      originPolicy = policy
    },
    allowOnceNav(conversationId, origin) {
      if (conversationId === controlling) pendingNav.set(conversationId, origin)
    },
    finishNav(conversationId) {
      pendingNav.delete(conversationId)
    },
    agentNavigationCheck(url) {
      if (controlling === null) return { type: 'allow' }
      const allowed = new Set<string>(grants.get(controlling) ?? [])
      const pending = pendingNav.get(controlling)
      if (pending !== undefined) allowed.add(pending)
      const verdict = checkAgentNavigation(url, allowed)
      if (verdict.type === 'allow') {
        try {
          const origin = new URL(verdict.url).origin
          if (originPolicy?.isDenied(controlling, origin)) {
            const reason = `Blocked agent navigation to ${origin} (denied by permission rule)`
            note(`navigation to ${url.slice(0, 500)} blocked: ${reason}`)
            return { type: 'block', reason }
          }
          if (originPolicy?.requiresAsk?.(controlling, origin) && pending !== origin) {
            const reason = `Blocked agent navigation to ${origin} (approval required by permission rule)`
            note(`navigation to ${url.slice(0, 500)} blocked: ${reason}`)
            return { type: 'block', reason }
          }
        } catch {
          // fall through
        }
        return { type: 'allow' }
      }
      if (verdict.type === 'ask') {
        if (originPolicy?.isDenied(controlling, verdict.origin)) {
          const reason = `Blocked agent navigation to ${verdict.origin} (denied by permission rule)`
          note(`navigation to ${url.slice(0, 500)} blocked: ${reason}`)
          return { type: 'block', reason }
        }
        if (originPolicy?.isAllowed(controlling, verdict.origin)) {
          return { type: 'allow' }
        }
      }
      const reason =
        verdict.type === 'ask'
          ? `Blocked agent navigation to ${verdict.origin} (origin not allowed)`
          : verdict.reason
      note(`navigation to ${url.slice(0, 500)} blocked: ${reason}`)
      return { type: 'block', reason }
    },
    drainNavNotes(conversationId) {
      const list = navNotes.get(conversationId) ?? []
      navNotes.delete(conversationId)
      return list
    },
  }
}

/**
 * The app-wide bridge the durable `openpi.browser` extension reaches for. Set
 * by the IPC layer at startup; null in tests/headless contexts, where the
 * extension stays uninstalled.
 */
let installedBridge: BrowserAgentBridge | null = null

export function initBrowserAgentBridge(bridge: BrowserAgentBridge): void {
  installedBridge = bridge
}

export function getBrowserAgentBridge(): BrowserAgentBridge | null {
  return installedBridge
}
