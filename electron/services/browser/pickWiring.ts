/**
 * pickWiring.ts — owns the element picker's lifecycle for the browser view:
 * wraps start/end into BROWSER_PICK_STATE pushes (the renderer derives the
 * toolbar's picking state from them no matter who started the pick) and builds
 * the guest context menu against the same guards as the toolbar.
 */
import type { WebContents } from 'electron'
import type {
  BrowserPickResult,
  BrowserPickStartResult,
  BrowserPickState,
} from '../../../src/lib/ipc'
import type { CdpSessionManager } from './cdpSession'
import { attachBrowserContextMenu } from './browserMenu'
import { createElementPicker } from './elementPicker'

export interface PickWiring {
  start(): Promise<BrowserPickStartResult>
  cancel(): void
  /** Attach the context menu to a guest webContents (called on view create). */
  attachMenu(wc: WebContents): void
}

export function createPickWiring(deps: {
  cdp: CdpSessionManager
  emitResult: (result: BrowserPickResult) => void
  emitState: (state: BrowserPickState) => void
  /** Open DevTools (caller enforces the agent-control block). */
  openDevTools: () => void
}): PickWiring {
  // Every pick ending (picked or cancelled) returns the picker state to idle.
  const picker = createElementPicker({
    cdp: deps.cdp,
    emit: (result) => {
      deps.emitResult(result)
      deps.emitState({ type: 'idle' })
    },
  })

  const start = async (): Promise<BrowserPickStartResult> => {
    const result = await picker.start()
    deps.emitState(
      result.type === 'blocked' ? { type: 'blocked', reason: result.reason } : { type: 'picking' }
    )
    return result
  }

  return {
    start,
    cancel: () => picker.cancel(),
    attachMenu(wc) {
      attachBrowserContextMenu(wc, {
        emit: deps.emitResult,
        pickStart: () => void start(),
        copyImageAt: (x, y) => {
          if (!wc.isDestroyed()) wc.copyImageAt(x, y)
        },
        openDevTools: () => {
          // Inspect is open-only — never toggles an already-open DevTools shut.
          if (!wc.isDevToolsOpened()) deps.openDevTools()
        },
        agentControlled: () => deps.cdp.holder() === 'agent',
        page: () => ({ url: wc.getURL(), title: wc.getTitle() }),
      })
    },
  }
}
