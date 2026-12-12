import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { z } from 'zod'
import type { OutputLine, SessionReady } from '../../src/lib/ipc'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../src/lib/extensionUiTypes'
import { IPC, sessionEventSchema } from '../../src/lib/ipc'
import { extensionUiRequestSchema } from '../../src/lib/extensionUiTypes'
import type * as GitHost from '../git/gitHost'
import { captureAgentReviewEvent } from '../services/agentReview'
import { patchSessionReadyFromEvent } from '../session/sessionWindow'
import { truncate } from '../session/sessionEntryUtils'
import type {
  showSystemNotification as notifySystem,
  playSoundEffect as playSound,
} from '../services/notificationHost'
import type { SidecarMessage } from './hostProtocol'
import { NOTHING_TO_COMPACT } from './durable/compaction'

interface SidecarMessageDeps {
  getMainWindow: () => BrowserWindow | null
  normalizeSessionReady: (payload: SessionReady) => SessionReady
  applySessionReady: (ready: SessionReady, cwd: string) => void
  refreshSessionIndex: () => Promise<void>
  resolveActiveCwd: () => string
  resolveActiveSessionKey?: () => string | null | null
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
  /** Sends an extension response back to the active durable host (used by the remote hop). */
  sendExtensionUiResponse?: (response: ExtensionUiResponse) => void
}

const agentSettledEventSchema = z
  .object({
    type: z.literal('agent_settled'),
    aborted: z.boolean(),
    runFailure: z.object({ reason: z.string(), detail: z.string().optional() }).optional(),
  })
  .passthrough()

interface SessionEventSummary {
  type?: string
  success?: boolean
  finalError?: string
  errorMessage?: string
  message?: string
  error?: string
}

export function createSidecarMessageHandler(deps: SidecarMessageDeps) {
  // One failure alert per run: extension_error and exhausted retries already
  // fire their own notifications — the agent_settled.runFailure notification
  // must not repeat them. Reset when a new run starts.
  let runErrorNotified = false
  return function handleSidecarMessage(msg: SidecarMessage): void {
    switch (msg.type) {
      case 'ready':
      case 'stopped':
        return

      case 'session_ready': {
        const ready = deps.normalizeSessionReady(msg.payload)
        deps.applySessionReady(ready, ready.cwd)
        return
      }

      case 'session_event': {
        const parsedEvent = sessionEventSchema.safeParse(msg.event)
        if (!parsedEvent.success) return

        const event = parsedEvent.data as SessionEventSummary
        patchSessionReadyFromEvent(parsedEvent.data)
        deps.getMainWindow()?.webContents.send(IPC.SESSION_EVENT, parsedEvent.data)
        deps.emitSessionEvent?.(parsedEvent.data)
        if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') {
          captureAgentReviewEvent(
            deps.resolveActiveCwd(),
            parsedEvent.data,
            deps.resolveActiveSessionKey?.() ?? null
          )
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

        if (event.type === 'agent_start') {
          runErrorNotified = false
        }

        if (event.type === 'agent_settled') {
          const settled = agentSettledEventSchema.safeParse(parsedEvent.data)
          if (!settled.success) return
          const cwd = deps.resolveActiveCwd()
          const location = cwd ? ` in ${path.basename(cwd)}` : ''
          const failure = settled.data.runFailure
          if (failure) {
            if (!runErrorNotified) {
              const why = truncate(failure.detail ?? failure.reason, 120)
              deps.showSystemNotification(
                'notifyErrors',
                'Agent failed',
                `OpenPi stopped${location}: ${why}`
              )
              deps.playSoundEffect('soundErrors')
            }
            return
          }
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
          runErrorNotified = true
          deps.showSystemNotification(
            'notifyErrors',
            'OpenPi error',
            String(event.error ?? event.message ?? 'extension error')
          )
          deps.playSoundEffect('soundErrors')
        }

        if (event.type === 'auto_retry_end' && event.success === false) {
          // Failures alert under the errors pref — using notifyAgentStatus
          // here would suppress the agent_settled.runFailure alert even when
          // the user has status notifications off and errors on.
          runErrorNotified = true
          deps.showSystemNotification(
            'notifyErrors',
            'Agent failed',
            event.finalError ?? 'Auto-retry failed.'
          )
          deps.playSoundEffect('soundErrors')
        }

        if (
          event.type === 'compaction_end' &&
          event.errorMessage &&
          event.errorMessage !== NOTHING_TO_COMPACT
        ) {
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

      case 'output_append':
        deps.emitOutputLine(msg.line as OutputLine)
        return

      case 'extension_ui_request': {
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
