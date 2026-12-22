import { z } from 'zod'
import { extensionUiRequestSchema, type ExtensionUiRequest } from '../extensionUiTypes'
import {
  activityEntrySchema,
  agentReviewSummarySchema,
  gitChangedFileSchema,
  gitStatusResultSchema,
  mcpOAuthEventSchema,
  notificationSnapshotSchema,
  providerLoginEventSchema,
  sideQuestionEventSchema,
  type ActivityEntry,
  type AgentReviewSummary,
  type GitChangedFile,
  type GitStatusResult,
  type McpOAuthEvent,
  type NotificationSnapshot,
  type ProviderLoginEvent,
  type SideQuestionEvent,
} from '../ipc'
import { daemonCapabilitiesSchema } from './daemonClient'
import { setRuntimeCapabilities } from './runtimeCapabilities'
import type { SseFrame } from './sseStream'
import type { KeyedReplayChannel } from './webOpenPiHelpers'

const extensionUiDismissedSchema = z.object({
  id: z.string().min(1),
})

const fileTreeChangedSchema = z.object({
  cwd: z.string(),
})

const gitStatusChangedSchema = z.object({
  cwd: z.string(),
  status: gitStatusResultSchema,
})

const agentChangedFilesSchema = z.object({
  cwd: z.string(),
  count: z.number().int().nonnegative(),
  files: z.array(gitChangedFileSchema),
})

const agentReviewChangedSchema = z.object({
  cwd: z.string().nullable(),
  sessionKey: z.string().nullable(),
  summary: agentReviewSummarySchema,
})

export interface GlobalFrameTarget {
  readonly activeCwd: string | null
  readonly activeSessionPath: string | null
  readonly indexUpdated: Set<() => void>
  readonly activityUpdates: Set<(entry: ActivityEntry) => void>
  readonly notificationsUpdates: Set<(snapshot: NotificationSnapshot) => void>
  readonly permissionsChanged: Set<() => void>
  readonly extensionUiRequests: Set<(req: ExtensionUiRequest) => void>
  readonly pendingExtensionUi: Map<string, ExtensionUiRequest>
  readonly fileTreeChanged: Set<() => void>
  readonly gitStatusChanged: Set<(status: GitStatusResult) => void>
  readonly agentChangedFiles: Set<(payload: { count: number; files: GitChangedFile[] }) => void>
  readonly agentReviewChanged: Set<(summary: AgentReviewSummary) => void>
  readonly sideQuestionEvents: Set<(event: SideQuestionEvent) => void>
  readonly providerLoginEvents: Set<(event: ProviderLoginEvent) => void>
  readonly mcpOAuthEvents: KeyedReplayChannel<McpOAuthEvent>
  emitSessionEvent(raw: unknown): void
  onActiveGitStatusEvent?: (status: GitStatusResult) => void
  onActiveReviewEvent?: (summary: AgentReviewSummary) => void
}

export function dispatchGlobalFrame(target: GlobalFrameTarget, frame: SseFrame): void {
  switch (frame.event) {
    case 'control_update': {
      const parsed = daemonCapabilitiesSchema.safeParse(frame.data)
      if (parsed.success) {
        setRuntimeCapabilities({ controlEnabled: parsed.data.controlEnabled })
      }
      return
    }
    case 'session_index_updated':
      for (const cb of [...target.indexUpdated]) cb()
      return
    case 'activity_update': {
      const parsed = activityEntrySchema.safeParse(frame.data)
      if (parsed.success) {
        for (const cb of [...target.activityUpdates]) cb(parsed.data)
      }
      return
    }
    case 'notifications_update': {
      const parsed = notificationSnapshotSchema.safeParse(frame.data)
      if (parsed.success) {
        for (const cb of [...target.notificationsUpdates]) cb(parsed.data)
      }
      return
    }
    case 'permissions_changed':
      for (const cb of [...target.permissionsChanged]) cb()
      return
    case 'extension_ui_request': {
      const parsed = extensionUiRequestSchema.safeParse(frame.data)
      if (parsed.success) {
        target.pendingExtensionUi.set(parsed.data.id, parsed.data)
        for (const cb of [...target.extensionUiRequests]) cb(parsed.data)
      }
      return
    }
    case 'extension_ui_dismissed': {
      const parsed = extensionUiDismissedSchema.safeParse(frame.data)
      if (parsed.success) {
        target.pendingExtensionUi.delete(parsed.data.id)
        target.emitSessionEvent({
          type: 'ui_prompt_end',
          id: parsed.data.id,
          kind: 'gate',
          title: '',
        })
      }
      return
    }
    case 'file_tree_changed': {
      const parsed = fileTreeChangedSchema.safeParse(frame.data)
      if (parsed.success && target.activeCwd && parsed.data.cwd === target.activeCwd) {
        for (const cb of [...target.fileTreeChanged]) cb()
      }
      return
    }
    case 'git_status_changed': {
      const parsed = gitStatusChangedSchema.safeParse(frame.data)
      if (parsed.success && target.activeCwd && parsed.data.cwd === target.activeCwd) {
        target.onActiveGitStatusEvent?.(parsed.data.status)
        for (const cb of [...target.gitStatusChanged]) cb(parsed.data.status)
      }
      return
    }
    case 'agent_changed_files': {
      const parsed = agentChangedFilesSchema.safeParse(frame.data)
      if (parsed.success && target.activeCwd && parsed.data.cwd === target.activeCwd) {
        const payload = { count: parsed.data.count, files: parsed.data.files }
        for (const cb of [...target.agentChangedFiles]) cb(payload)
      }
      return
    }
    case 'agent_review_changed': {
      const parsed = agentReviewChangedSchema.safeParse(frame.data)
      if (
        parsed.success &&
        target.activeCwd &&
        target.activeSessionPath &&
        parsed.data.cwd === target.activeCwd &&
        parsed.data.sessionKey === target.activeSessionPath
      ) {
        target.onActiveReviewEvent?.(parsed.data.summary)
        for (const cb of [...target.agentReviewChanged]) cb(parsed.data.summary)
      }
      return
    }
    case 'side_question_event': {
      const parsed = sideQuestionEventSchema.safeParse(frame.data)
      if (parsed.success) {
        for (const cb of [...target.sideQuestionEvents]) cb(parsed.data)
      }
      return
    }
    case 'provider_login_event': {
      const parsed = providerLoginEventSchema.safeParse(frame.data)
      if (parsed.success) {
        for (const cb of [...target.providerLoginEvents]) cb(parsed.data)
      }
      return
    }
    case 'mcp_oauth_event': {
      const parsed = mcpOAuthEventSchema.safeParse(frame.data)
      if (parsed.success) {
        target.mcpOAuthEvents.emit(parsed.data, {
          key: parsed.data.serverName,
          persist: parsed.data.type === 'auth',
        })
      }
      return
    }
    default:
      return
  }
}
