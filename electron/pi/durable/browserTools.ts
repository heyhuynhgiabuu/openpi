/**
 * browserTools.ts — the `openpi.browser` durable extension: the agent's tool
 * surface over the in-app Browser tab. All tools are `deferred` (reached via
 * tool_search / codemode). Privileged work stays in services/browser — this
 * file is the adapter entry; the tool bodies live in browserToolsCore.ts.
 */
import { defineExtension } from '@earendil-works/pi-durable'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'

import type { BrowserAgentBridge } from '../../services/browser/browserAgentBridge'
import type { AgentPage } from '../../services/browser/agentSession'
import type { CdpSession } from '../../services/browser/cdpSession'
import type { ReviewAsk } from './reviewAsk'
import { buildBrowserTools, type BrowserToolHost } from './browserToolsCore'

export const BROWSER_TOOLS_EXTENSION = 'openpi.browser'

export interface BrowserToolsDeps {
  /** The main-process control bridge; null where no browser surface exists. */
  getBridge: () => BrowserAgentBridge | null
  /** The approval ask, shared with the policy/review gates (uiGate.ask). */
  ask?: ReviewAsk
  /** Remote (SSH) conversations cannot drive the local guest view. */
  isRemoteConversation?: (
    conversationId: number,
    read: ToolExecutionApi,
    context: Context
  ) => Promise<boolean>
  /** Watch a conversation's run settle — covers untracked conversations too. */
  watchRunSettled?: (conversationId: number, onSettled: () => void) => Promise<() => Promise<void>>
  /** True when `openpi.policy` already ran the durable origin gate in `beforeTool`. */
  durableOriginGate?: boolean
  isMacPlatform?: boolean
}

export function createBrowserToolsExtension(deps: BrowserToolsDeps) {
  // Page state (uids, console buffer) survives across calls on one session.
  const host: BrowserToolHost = {
    deps,
    states: new WeakMap<CdpSession, AgentPage>(),
    isMac: deps.isMacPlatform ?? process.platform === 'darwin',
  }
  return defineExtension({ name: BROWSER_TOOLS_EXTENSION, tools: buildBrowserTools(host) })
}
