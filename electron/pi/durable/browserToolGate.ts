/**
 * browserToolGate.ts — the shared gates every `openpi.browser` tool call
 * passes through: remote/locality checks, the control lock (with a settle
 * watch so untracked conversations can't strand it), and lazy CDP attach.
 */
import type { Context } from '@earendil-works/chord/context'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import type { ImageContent, TextContent } from '@earendil-works/pi-ai'

import {
  acquireAgentPage,
  enableAgentDomains,
  type AgentPage,
} from '../../services/browser/agentSession'
import type { BrowserAgentBridge } from '../../services/browser/browserAgentBridge'
import type { BrowserViewController } from '../../services/browser/browserView'
import type { CdpSession } from '../../services/browser/cdpSession'
import type { BrowserToolsDeps } from './browserTools'

export interface ToolResult {
  output: (TextContent | ImageContent)[]
  isError?: boolean
}

export const toolText = (t: string): ToolResult => ({ output: [{ type: 'text', text: t }] })
export const toolFail = (t: string): ToolResult => ({
  output: [{ type: 'text', text: t }],
  isError: true,
})

interface GateErr {
  type: 'err'
  result: ToolResult
}
export type ToolGate =
  | { type: 'ok'; bridge: BrowserAgentBridge; controller: BrowserViewController }
  | GateErr
export type ToolSetup = { type: 'ok'; bridge: BrowserAgentBridge; page: AgentPage } | GateErr

export function createToolGate(deps: BrowserToolsDeps, states: WeakMap<CdpSession, AgentPage>) {
  // Control must release when the owning run settles — including conversations
  // nobody else watches (subagent children), via watchRunSettled. The watch
  // stays up until the settle fires: endRun also clears the stopped mark.
  const settleWatchers = new Set<number>()
  const ensureSettleWatch = (bridge: BrowserAgentBridge, conversationId: number): void => {
    const watch = deps.watchRunSettled
    if (!watch || settleWatchers.has(conversationId)) return
    settleWatchers.add(conversationId)
    let settled = false
    let stop: (() => Promise<void>) | null = null
    const stopWatcher = () => void stop?.().catch(() => undefined)
    void watch(conversationId, () => {
      settled = true
      settleWatchers.delete(conversationId)
      stopWatcher()
      bridge.endRun(conversationId)
    }).then(
      (handle) => {
        if (settled) void handle().catch(() => undefined)
        else stop = handle
      },
      () => settleWatchers.delete(conversationId)
    )
  }

  /** Gate: not remote, bridge exists, this conversation may hold control. */
  const gate = async (api: ToolExecutionApi, context: Context): Promise<ToolGate> => {
    if (await deps.isRemoteConversation?.(api.conversationId, api, context)) {
      return {
        type: 'err',
        result: toolFail('Browser control is unavailable for remote (SSH) conversations.'),
      }
    }
    const bridge = deps.getBridge()
    if (!bridge) {
      return {
        type: 'err',
        result: toolFail('Browser control is unavailable in this environment.'),
      }
    }
    const control = bridge.acquireControl(api.conversationId)
    if (control.type === 'blocked') return { type: 'err', result: toolFail(control.reason) }
    ensureSettleWatch(bridge, api.conversationId)
    const controller = bridge.controller()
    if (!controller) return { type: 'err', result: toolFail('The browser is unavailable.') }
    return { type: 'ok', bridge, controller }
  }

  const setup = async (api: ToolExecutionApi, context: Context): Promise<ToolSetup> => {
    const ready = await gate(api, context)
    if (ready.type === 'err') return ready
    const acquired = acquireAgentPage(ready.controller.cdp(), states)
    if (acquired.type === 'blocked') return { type: 'err', result: toolFail(acquired.reason) }
    await enableAgentDomains(acquired.page)
    return { type: 'ok', bridge: ready.bridge, page: acquired.page }
  }

  const withNotes = (bridge: BrowserAgentBridge, conversationId: number, body: string): string => {
    const notes = bridge.drainNavNotes(conversationId)
    if (notes.length === 0) return body
    return `${body}\n[blocked navigations since last call]\n${notes.map((n) => `- ${n}`).join('\n')}`
  }

  const uidOrError = (page: AgentPage, uid: number): number | ToolResult =>
    page.uids.get(uid) ??
    toolFail(`Unknown uid ${uid} — take a fresh snapshot (uids go stale on navigation).`)

  return { gate, setup, withNotes, uidOrError }
}
