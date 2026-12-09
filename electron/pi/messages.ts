import path from 'node:path'
import { type BrowserWindow, shell } from 'electron'
import { z } from 'zod'
import type { OutputLine, SessionReady } from '../../src/lib/ipc'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../src/lib/extensionUiTypes'
import { IPC, sessionEventSchema } from '../../src/lib/ipc'
import { extensionUiRequestSchema } from '../../src/lib/extensionUiTypes'
import type * as GitHost from '../git/gitHost'
import { captureAgentReviewEvent } from '../services/agentReview'
import { setAgentReviewWindow } from '../services/agentReviewStore'
import type {
  showSystemNotification as notifySystem,
  playSoundEffect as playSound,
} from '../services/notificationHost'
import { routeProviderLoginEvent } from './providerEvents'
import { sidecarMessageSchema } from './sidecarContracts'
import { isStaleExtensionCtxEvent } from './staleCtx'

interface SidecarMessageDeps {
  getMainWindow: () => BrowserWindow | null
  normalizeSessionReady: (payload: SessionReady) => SessionReady | Promise<SessionReady>
  applySessionReady: (ready: SessionReady, cwd: string) => void
  refreshSessionIndex: () => Promise<void>
  resolveActiveCwd: () => string | null
  showSystemNotification: typeof notifySystem
  playSoundEffect: typeof playSound
  getGitHost: () => Promise<typeof GitHost>
  emitSessionError: (message: string, code?: string) => void
  emitOutputLine: (line: OutputLine) => void
  /** Remote SSE fan-out: receives every validated session event. */
  emitSessionEvent?: (event: { type?: string; id?: string }) => void
  /** Remote registry hop for extension UI prompts. */
  bridgeExtensionUi?: (
    request: ExtensionUiRequest,
    relay: (response: ExtensionUiResponse) => void
  ) => boolean
  /** Sends an extension response to the sidecar (used by the remote hop). */
  sendExtensionUiResponse?: (response: ExtensionUiResponse) => void
}

const agentSettledEventSchema = z
  .object({ type: z.literal('agent_settled'), aborted: z.boolean() })
  .passthrough()

interface SessionEventSummary {
  type?: string
  success?: boolean
  finalError?: string
  errorMessage?: string
  message?: string
}

export function createSidecarMessageHandler(deps: SidecarMessageDeps) {
  return function handleSidecarMessage(raw: unknown): void {
    const parsedMessage = sidecarMessageSchema.safeParse(raw)
    if (!parsedMessage.success) return
    const msg = parsedMessage.data
    switch (msg.type) {
      case 'ready':
      case 'stopped':
        return

      case 'session_ready': {
        void Promise.resolve(deps.normalizeSessionReady(msg.payload))
          .then((ready) => {
            deps.applySessionReady(ready, ready.cwd)
          })
          .catch((error: unknown) => {
            deps.emitSessionError(
              error instanceof Error ? error.message : String(error),
              'session_ready_normalize_failed'
            )
          })
        return
      }

      case 'session_event': {
        const parsedEvent = sessionEventSchema.safeParse(msg.event)
        if (!parsedEvent.success) return
        if (isStaleExtensionCtxEvent(parsedEvent.data)) return

        const event = parsedEvent.data as SessionEventSummary
        const window = deps.getMainWindow()
        setAgentReviewWindow(window)
        deps.getMainWindow()?.webContents.send(IPC.SESSION_EVENT, parsedEvent.data)
        deps.emitSessionEvent?.(parsedEvent.data)
        if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') {
          captureAgentReviewEvent(deps.resolveActiveCwd(), parsedEvent.data)
        }

        if (event.type === 'agent_end') {
          setTimeout(() => {
            void deps.refreshSessionIndex()
          }, 0)
          const cwd = deps.resolveActiveCwd()
          if (cwd) {
            void deps.getGitHost().then(async (git) => {
              try {
                const status = await git.getGitStatus(cwd)
                const files = status?.files ?? []
                if (files.length > 0) {
                  deps.getMainWindow()?.webContents.send(IPC.AGENT_CHANGED_FILES, {
                    count: files.length,
                    files,
                  })
                }
              } catch {
                // non-fatal — git may not be available in all workspaces
              }
            })
          }
        }

        if (event.type === 'agent_settled') {
          const settled = agentSettledEventSchema.safeParse(parsedEvent.data)
          if (!settled.success) return
          const cwd = deps.resolveActiveCwd()
          const location = cwd ? ` in ${path.basename(cwd)}` : ''
          deps.showSystemNotification(
            'notifyAgentStatus',
            settled.data.aborted ? 'Agent stopped' : 'Agent complete',
            settled.data.aborted
              ? `OpenPi stopped before finishing work${location}.`
              : `OpenPi finished working${location}.`
          )
          deps.playSoundEffect('soundAgentStatus')
        }

        if (event.type === 'extension_error') {
          deps.showSystemNotification(
            'notifyErrors',
            'OpenPi error',
            String(event.message ?? 'extension error')
          )
          deps.playSoundEffect('soundErrors')
        }

        if (event.type === 'auto_retry_end' && event.success === false) {
          deps.showSystemNotification(
            'notifyAgentStatus',
            'Agent needs attention',
            event.finalError ?? 'Auto-retry failed.'
          )
          deps.playSoundEffect('soundAgentStatus')
        }

        if (event.type === 'compaction_end' && event.errorMessage) {
          deps.showSystemNotification('notifyErrors', 'OpenPi error', event.errorMessage)
          deps.playSoundEffect('soundErrors')
        }

        return
      }

      case 'session_error':
        deps.emitSessionError(msg.message, msg.code)
        return

      case 'session_index_updated':
        void deps.refreshSessionIndex()
        return

      case 'provider_login_event':
        routeProviderLoginEvent(msg.event, {
          openExternal: (url) => shell.openExternal(url),
          emit: (event) => deps.getMainWindow()?.webContents.send(IPC.PROVIDER_LOGIN_EVENT, event),
          emitError: (message) => deps.emitSessionError(message),
        })
        return

      case 'output_append':
        deps.emitOutputLine(msg.line as OutputLine)
        return

      case 'extension_ui_request': {
        // Remote hop: bridged prompts hold their sidecar response until the
        // desktop dialog or a paired device settles the gate (first wins).
        const bridged = extensionUiRequestSchema.safeParse(msg.request)
        if (bridged.success) {
          deps.bridgeExtensionUi?.(bridged.data, (response) => {
            deps.sendExtensionUiResponse?.(response)
          })
        }
        deps.getMainWindow()?.webContents.send(IPC.EXTENSION_UI_REQUEST, msg.request)
        return
      }

      case 'error':
        deps.emitSessionError(msg.message)
        return

      default:
        return
    }
  }
}
