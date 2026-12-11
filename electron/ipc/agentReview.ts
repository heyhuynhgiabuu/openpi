import type { IpcMain } from 'electron'
import {
  type AgentReviewSummary,
  agentReviewChangeRequestSchema,
  agentReviewClearRequestSchema,
  agentReviewHunkRequestSchema,
  agentReviewSummarySchema,
  IPC,
} from '../../src/lib/ipc'
import {
  clearAgentReviewChanges,
  keepAgentReviewChange,
  keepAgentReviewHunk,
  revertAgentReviewChange,
  revertAgentReviewChanges,
  revertAgentReviewHunk,
} from '../services/agentReview'
import { getAgentReviewSummary, getChange } from '../services/agentReviewStore'

interface AgentReviewIpcDeps {
  ipcMain: IpcMain
  getCwd: () => string | null
  getSessionKey?: () => string | null
}

export function registerAgentReviewIpc(deps: AgentReviewIpcDeps): void {
  const sessionKey = () => deps.getSessionKey?.()
  const emptySummary = (): AgentReviewSummary => agentReviewSummarySchema.parse({ changes: [] })
  const summarize = (): AgentReviewSummary => {
    const activeCwd = deps.getCwd()
    if (!activeCwd) return emptySummary()
    return agentReviewSummarySchema.parse(getAgentReviewSummary(activeCwd, sessionKey()))
  }
  const isOwned = (id: string): boolean => {
    const activeCwd = deps.getCwd()
    if (!activeCwd) return false
    const change = getChange(id)
    if (!change || change.cwd !== activeCwd) return false
    const activeSession = sessionKey()
    if (activeSession !== undefined && (change.sessionKey ?? null) !== activeSession) return false
    return true
  }

  deps.ipcMain.handle(IPC.AGENT_REVIEW_LIST, summarize)

  deps.ipcMain.handle(IPC.AGENT_REVIEW_KEEP, (_event, raw: unknown): AgentReviewSummary => {
    const { id } = agentReviewChangeRequestSchema.parse(raw)
    if (isOwned(id)) keepAgentReviewChange(id)
    return summarize()
  })

  deps.ipcMain.handle(IPC.AGENT_REVIEW_REVERT, (_event, raw: unknown): AgentReviewSummary => {
    const { id } = agentReviewChangeRequestSchema.parse(raw)
    if (isOwned(id)) revertAgentReviewChange(id)
    return summarize()
  })

  deps.ipcMain.handle(IPC.AGENT_REVIEW_KEEP_HUNK, (_event, raw: unknown): AgentReviewSummary => {
    const { id, index } = agentReviewHunkRequestSchema.parse(raw)
    if (isOwned(id)) keepAgentReviewHunk(id, index)
    return summarize()
  })

  deps.ipcMain.handle(IPC.AGENT_REVIEW_REVERT_HUNK, (_event, raw: unknown): AgentReviewSummary => {
    const { id, index } = agentReviewHunkRequestSchema.parse(raw)
    if (isOwned(id)) revertAgentReviewHunk(id, index)
    return summarize()
  })

  deps.ipcMain.handle(IPC.AGENT_REVIEW_REVERT_ALL, (): AgentReviewSummary => {
    const activeCwd = deps.getCwd()
    if (!activeCwd) return emptySummary()
    return agentReviewSummarySchema.parse(revertAgentReviewChanges(activeCwd, sessionKey()))
  })

  deps.ipcMain.handle(IPC.AGENT_REVIEW_CLEAR, (_event, raw: unknown): AgentReviewSummary => {
    agentReviewClearRequestSchema.parse(raw)
    const activeCwd = deps.getCwd()
    if (!activeCwd) return emptySummary()
    return agentReviewSummarySchema.parse(clearAgentReviewChanges(activeCwd, sessionKey()))
  })
}
