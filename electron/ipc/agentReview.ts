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
  const summarize = (): AgentReviewSummary =>
    agentReviewSummarySchema.parse(getAgentReviewSummary(deps.getCwd(), sessionKey()))
  const isOwned = (id: string): boolean => {
    const change = getChange(id)
    if (!change) return false
    const activeCwd = deps.getCwd()
    const activeSession = sessionKey()
    if (activeCwd && change.cwd !== activeCwd) return false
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
    return agentReviewSummarySchema.parse(revertAgentReviewChanges(deps.getCwd(), sessionKey()))
  })

  deps.ipcMain.handle(IPC.AGENT_REVIEW_CLEAR, (_event, raw: unknown): AgentReviewSummary => {
    const payload = agentReviewClearRequestSchema.parse(raw)
    return agentReviewSummarySchema.parse(
      clearAgentReviewChanges(payload.cwd ?? deps.getCwd(), sessionKey())
    )
  })
}
