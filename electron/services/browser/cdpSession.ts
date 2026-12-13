/**
 * cdpSession.ts — the single owner of `webContents.debugger` for the guest
 * browser view. The element picker and (later) the `openpi.browser` agent
 * surface are mutually exclusive owners, and every command passes a domain
 * allowlist so neither surface can gain script execution in the untrusted
 * page (no Runtime.evaluate / callFunctionOn / compileScript). Accessed
 * through the same minimal seam the picker used so it is unit-testable
 * with a fake.
 */
import type { PickerWebContentsLike } from './elementPicker'

export type CdpOwner = 'picker' | 'agent'

export interface CdpSessionHandlers {
  /** CDP `message` events (method + params) for the current owner only. */
  onMessage?: (method: string, params: unknown) => void
  /** The session was lost externally (detach, destruction) or force-released. */
  onLost?: (reason: string) => void
}

export interface CdpSession {
  readonly owner: CdpOwner
  readonly contents: PickerWebContentsLike
  send(method: string, params?: Record<string, unknown>): Promise<unknown>
  release(): void
}

export type CdpAcquireResult =
  | { type: 'ok'; session: CdpSession }
  | { type: 'blocked'; reason: string }

export interface CdpSessionManager {
  acquire(owner: CdpOwner, handlers?: CdpSessionHandlers): CdpAcquireResult
  /** Force-release the session held by `owner` (e.g. user Stop). No-op when free. */
  releaseOwner(owner: CdpOwner, reason?: string): void
  holder(): CdpOwner | null
}

/** Explicit method allowlist: read/observe/input only. A domain-level list would
 * smuggle in script execution (Page.addScriptToEvaluateOnNewDocument,
 * Page.setDocumentContent, Page.createIsolatedWorld) and DOM mutation
 * (DOM.setOuterHTML → `<img onerror=…>`), and Page.navigate would bypass
 * agentPolicy — agent navigation goes through webContents.loadURL, never CDP.
 * Runtime.enable is the only Runtime method: it unlocks consoleAPICalled events. */
const ALLOWED_METHODS: ReadonlySet<string> = new Set([
  'DOM.enable',
  'DOM.disable',
  'DOM.getDocument',
  'DOM.describeNode',
  'DOM.getOuterHTML',
  'DOM.getBoxModel',
  'DOM.getContentQuads',
  'DOM.focus',
  'DOM.scrollIntoViewIfNeeded',
  'Overlay.enable',
  'Overlay.disable',
  'Overlay.setInspectMode',
  'Overlay.highlightNode',
  'Overlay.hideHighlight',
  'Page.enable',
  'Page.captureScreenshot',
  'Page.getLayoutMetrics',
  'Accessibility.enable',
  'Accessibility.getFullAXTree',
  'Accessibility.queryAXTree',
  'Accessibility.getPartialAXTree',
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.insertText',
  'Log.enable',
  'Runtime.enable',
])

export function isAllowedCdpMethod(method: string): boolean {
  return ALLOWED_METHODS.has(method)
}

export interface CdpSessionDeps {
  contents: () => PickerWebContentsLike | null
}

const BLOCKED_BY: Record<CdpOwner, string> = {
  picker: 'The element picker is active',
  agent: 'The agent is controlling the browser',
}

const ATTACH_FAILED: Record<CdpOwner, string> = {
  picker: 'Close DevTools to pick an element',
  agent: 'Close DevTools so the agent can control the browser',
}

export function createCdpSessionManager(deps: CdpSessionDeps): CdpSessionManager {
  interface Held {
    owner: CdpOwner
    contents: PickerWebContentsLike
    handlers: CdpSessionHandlers
    onMessage: (...args: unknown[]) => void
    onDetach: (...args: unknown[]) => void
    onDestroyed: (...args: unknown[]) => void
    session: CdpSession
  }
  let held: Held | null = null

  const drop = (current: Held, reason: string, notify: boolean) => {
    if (held !== current) return
    held = null
    const wc = current.contents
    wc.debugger.removeListener('message', current.onMessage)
    wc.debugger.removeListener('detach', current.onDetach)
    wc.removeListener('destroyed', current.onDestroyed)
    if (!wc.isDestroyed() && wc.debugger.isAttached()) {
      try {
        wc.debugger.detach()
      } catch {
        /* contents closing */
      }
    }
    if (notify) current.handlers.onLost?.(reason)
  }

  return {
    acquire(owner, handlers = {}) {
      if (held) {
        // Only the agent may re-enter an existing session (tool calls arrive
        // on the same owner across a run). The picker is a one-shot flow: a
        // same-owner acquire there is a restart racing a pending release, and
        // handing back the old session would let stale cleanup detach it.
        if (held.owner === owner) {
          if (owner === 'agent') return { type: 'ok', session: held.session }
          return { type: 'blocked', reason: 'The element picker is already active' }
        }
        return { type: 'blocked', reason: BLOCKED_BY[held.owner] }
      }
      const wc = deps.contents()
      if (!wc || wc.isDestroyed()) {
        return { type: 'blocked', reason: 'Open a page in the browser first' }
      }
      try {
        wc.debugger.attach('1.3')
      } catch {
        return { type: 'blocked', reason: ATTACH_FAILED[owner] }
      }
      const current: Held = {
        owner,
        contents: wc,
        handlers,
        onMessage: (_event, method, params) => {
          if (typeof method === 'string') handlers.onMessage?.(method, params)
        },
        onDetach: () => drop(current, 'detached', true),
        onDestroyed: () => drop(current, 'destroyed', true),
        session: {
          owner,
          contents: wc,
          send(method, params) {
            if (held !== current) {
              return Promise.reject(new Error('CDP session is no longer held'))
            }
            if (!isAllowedCdpMethod(method)) {
              return Promise.reject(new Error(`CDP method ${method} is not allowed`))
            }
            return wc.debugger.sendCommand(method, params)
          },
          release() {
            drop(current, 'released', false)
          },
        },
      }
      held = current
      wc.debugger.on('message', current.onMessage)
      wc.debugger.on('detach', current.onDetach)
      wc.on('destroyed', current.onDestroyed)
      return { type: 'ok', session: current.session }
    },
    releaseOwner(owner, reason = 'released') {
      if (held?.owner === owner) drop(held, reason, true)
    },
    holder() {
      return held?.owner ?? null
    },
  }
}
