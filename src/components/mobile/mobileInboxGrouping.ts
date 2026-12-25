import { parseDurableConversationId } from '../../lib/conversationViewAdapter'
import type {
  AskQuestionExtensionUiRequest,
  ConfirmExtensionUiRequest,
} from '../../lib/extensionUiStore'
import type { ExtensionUiRequest } from '../../lib/extensionUiTypes'
import type { ActivityEntry, NotificationItem, SessionListItem } from '../../lib/ipc'

export interface MobileInboxConfirmItem {
  readonly request: ConfirmExtensionUiRequest
  readonly session: SessionListItem | null
  readonly targetPath: string | null
  readonly title: string
  readonly subtitle: string | null
}

export interface MobileInboxQuestionItem {
  readonly request: AskQuestionExtensionUiRequest
  readonly session: SessionListItem | null
  readonly targetPath: string | null
  readonly title: string
  readonly subtitle: string | null
}

export interface MobileInboxSessionItem {
  readonly session: SessionListItem
  readonly activity: ActivityEntry | null
  readonly unreadCount: number
  readonly unreadNotificationIds: readonly number[]
  readonly isPinned: boolean
  readonly isActive: boolean
  readonly reviewChangeCount: number
}

export interface MobileInboxGroups {
  readonly needsYouConfirmGates: readonly MobileInboxConfirmItem[]
  readonly needsYouQuestions: readonly MobileInboxQuestionItem[]
  readonly running: readonly MobileInboxSessionItem[]
  readonly readyToReview: readonly MobileInboxSessionItem[]
  readonly recent: readonly MobileInboxSessionItem[]
}

export function formatElapsedMs(sinceMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - sinceMs) / 1000))
  if (diffSec < 60) return `${diffSec}s`
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  return `${hrs}h ${mins % 60}m`
}

function findSessionForContext(
  sessionsByConvId: ReadonlyMap<number, SessionListItem>,
  req: ExtensionUiRequest
): SessionListItem | null {
  const ctx = req.context
  if (!ctx) return null
  if (ctx.rootConversationId !== undefined) {
    const root = sessionsByConvId.get(ctx.rootConversationId)
    if (root) return root
  }
  if (ctx.conversationId !== undefined) {
    return sessionsByConvId.get(ctx.conversationId) ?? null
  }
  return null
}

function gateContextLabel(
  req: ExtensionUiRequest,
  matched: SessionListItem | null
): { title: string; subtitle: string | null } {
  const ctx = req.context
  const title = matched?.title || ctx?.sessionTitle || req.title || 'Approval required'
  const parts: string[] = []
  const ws = matched?.workspaceName || ctx?.workspaceName
  if (ws) parts.push(ws)
  if (ctx?.subagentName) parts.push(`subagent: ${ctx.subagentName}`)
  else if (ctx?.rootConversationId !== undefined && ctx.conversationId !== ctx.rootConversationId) {
    parts.push('subagent')
  }
  return { title, subtitle: parts.length > 0 ? parts.join(' · ') : null }
}

export function groupMobileInbox(input: {
  readonly sessions: readonly SessionListItem[]
  readonly activity: readonly ActivityEntry[]
  readonly notifications: readonly NotificationItem[]
  readonly uiQueue: readonly ExtensionUiRequest[]
  readonly pinnedSessions: ReadonlySet<string>
  readonly activeSessionPath: string | null
  readonly activeStreaming: boolean
  readonly activeReviewChangeCount: number
}): MobileInboxGroups {
  const sessionsByConvId = new Map<number, SessionListItem>()
  for (const s of input.sessions) {
    const convId = parseDurableConversationId(s.path)
    if (convId !== null) sessionsByConvId.set(convId, s)
  }

  const activityByPath = new Map<string, ActivityEntry>()
  for (const entry of input.activity) {
    activityByPath.set(entry.sessionPath, entry)
  }

  const unreadByPath = new Map<string, number[]>()
  for (const note of input.notifications) {
    if (note.readAt !== null) continue
    const list = unreadByPath.get(note.sessionPath) ?? []
    list.push(note.id)
    unreadByPath.set(note.sessionPath, list)
  }

  const needsYouConfirmGates: MobileInboxConfirmItem[] = []
  const needsYouQuestions: MobileInboxQuestionItem[] = []
  for (const req of input.uiQueue) {
    const session = findSessionForContext(sessionsByConvId, req)
    const fallbackConvId = req.context?.rootConversationId ?? req.context?.conversationId
    const targetPath =
      session?.path ?? (fallbackConvId !== undefined ? `durable://${fallbackConvId}` : null)
    const { title, subtitle } = gateContextLabel(req, session)
    if (req.method === 'confirm') {
      needsYouConfirmGates.push({ request: req, session, targetPath, title, subtitle })
    } else if (req.method === 'ask_question') {
      needsYouQuestions.push({ request: req, session, targetPath, title, subtitle })
    }
  }

  const running: MobileInboxSessionItem[] = []
  const readyToReview: MobileInboxSessionItem[] = []
  const recent: MobileInboxSessionItem[] = []

  for (const session of input.sessions) {
    const activity = activityByPath.get(session.path) ?? null
    const unreadNotificationIds = unreadByPath.get(session.path) ?? []
    const isActive = session.path === input.activeSessionPath
    const isPinned = input.pinnedSessions.has(session.path)
    const reviewChangeCount = isActive ? input.activeReviewChangeCount : 0
    const item: MobileInboxSessionItem = {
      session,
      activity,
      unreadCount: unreadNotificationIds.length,
      unreadNotificationIds,
      isPinned,
      isActive,
      reviewChangeCount,
    }
    const isRunning =
      activity?.status === 'running' ||
      activity?.status === 'compacting' ||
      (isActive && input.activeStreaming)
    if (isRunning) {
      running.push(item)
      continue
    }
    const needsReview =
      activity?.status === 'unreviewed' ||
      activity?.status === 'error' ||
      activity?.status === 'needs_input' ||
      unreadNotificationIds.length > 0 ||
      reviewChangeCount > 0
    if (needsReview) {
      readyToReview.push(item)
      continue
    }
    recent.push(item)
  }

  recent.sort((a, b) => Number(b.isPinned) - Number(a.isPinned))

  return {
    needsYouConfirmGates,
    needsYouQuestions,
    running,
    readyToReview,
    recent,
  }
}
