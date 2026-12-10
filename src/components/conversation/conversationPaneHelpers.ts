import type { SessionHistoryMessage } from '../../lib/ipc'
import type { Message } from '../../types/session'

type AssistantGroup = {
  kind: 'assistant-group'
  messages: SessionHistoryMessage[]
  id: string
}

type OtherEntry = {
  kind: 'other'
  id: string
  message: Message
}

export type RenderItem = AssistantGroup | OtherEntry

type RenderRole = 'assistant' | 'user' | 'system' | 'extension'

export function groupMessages(messages: Message[]): RenderItem[] {
  const result: RenderItem[] = []
  let i = 0
  while (i < messages.length) {
    const msg = messages[i] as SessionHistoryMessage
    if (msg.role === 'assistant') {
      const group: SessionHistoryMessage[] = []
      while (i < messages.length && (messages[i] as SessionHistoryMessage).role === 'assistant') {
        group.push(messages[i] as SessionHistoryMessage)
        i++
      }
      result.push({
        kind: 'assistant-group',
        messages: group,
        id: group[0].id,
      })
    } else {
      result.push({ kind: 'other', id: messages[i].id, message: messages[i] })
      i++
    }
  }
  return result
}

function getRenderRole(item: RenderItem): RenderRole {
  if (item.kind === 'assistant-group') return 'assistant'
  if (item.message.role === 'system') return 'system'
  if (item.message.role === 'extension') return 'extension'
  return 'user'
}

export function getTopSpacing(items: RenderItem[], index: number): number {
  if (index <= 0) return 0

  const prevRole = getRenderRole(items[index - 1])
  const currRole = getRenderRole(items[index])

  if ((prevRole === 'assistant' || prevRole === 'system') && currRole === 'user') return 48
  if (prevRole === 'user' && currRole === 'assistant') return 12
  if (prevRole === 'assistant' && currRole === 'assistant') return 28

  return 0
}

export function formatRelativeTime(value: string | null | undefined): string {
  if (!value) return 'Unknown'

  const timestamp = new Date(value).getTime()
  if (!Number.isFinite(timestamp)) return 'Unknown'

  const diffSeconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000))
  const minute = 60
  const hour = minute * 60
  const day = hour * 24

  if (diffSeconds < 45) return 'just now'
  if (diffSeconds < hour) {
    const minutes = Math.max(1, Math.round(diffSeconds / minute))
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
  }
  if (diffSeconds < day) {
    const hours = Math.max(1, Math.round(diffSeconds / hour))
    return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  }
  if (diffSeconds < day * 2) return 'yesterday'
  if (diffSeconds < day * 30) {
    const days = Math.max(2, Math.round(diffSeconds / day))
    return `${days} days ago`
  }

  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(timestamp))
}

export function formatBranchLabel(branch: string | null | undefined): string {
  if (!branch) return 'No git branch'
  if (branch === 'main' || branch === 'master') return `Main branch (${branch})`
  return `Branch ${branch}`
}

export interface ScrollMetrics {
  scrollSize: number
  scrollOffset: number
  viewportSize: number
}

export function createScrollController(opts: {
  getMetrics: () => ScrollMetrics | null
  isAtBottom: () => boolean
  setIsAtBottom: (value: boolean) => void
  setShowScrollBtn: (value: boolean) => void
  scrollToBottomIndex: (smooth: boolean) => void
  timeoutMs?: number
}) {
  let scrollingToBottom = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const clearTimer = () => {
    if (timer) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const updateScrollState = () => {
    const metrics = opts.getMetrics()
    if (!metrics) return
    const dist = metrics.scrollSize - metrics.scrollOffset - metrics.viewportSize
    if (scrollingToBottom) {
      if (dist <= 80) {
        scrollingToBottom = false
        clearTimer()
        opts.setIsAtBottom(true)
        opts.setShowScrollBtn(false)
      }
      return
    }
    opts.setShowScrollBtn(dist > 280)
    if (dist < 80) opts.setIsAtBottom(true)
    else if (dist > 120) opts.setIsAtBottom(false)
  }

  const handleListResize = () => {
    if (opts.isAtBottom() && !scrollingToBottom) opts.scrollToBottomIndex(false)
    updateScrollState()
  }

  const handleScrollEnd = () => {
    scrollingToBottom = false
    clearTimer()
    updateScrollState()
  }

  const scrollToBottom = () => {
    scrollingToBottom = true
    opts.setIsAtBottom(true)
    opts.setShowScrollBtn(false)
    opts.scrollToBottomIndex(true)
    clearTimer()
    timer = setTimeout(() => {
      scrollingToBottom = false
      timer = undefined
      updateScrollState()
    }, opts.timeoutMs ?? 600)
  }

  return {
    updateScrollState,
    handleListResize,
    handleScrollEnd,
    scrollToBottom,
    cleanup: clearTimer,
  }
}
