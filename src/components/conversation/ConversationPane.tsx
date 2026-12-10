import { ArrowDown } from '@/lib/icons'
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  createStore,
  createTrackedEffect,
  onCleanup,
  reconcile,
  Show,
} from 'solid-js'
import { VList, type VListHandle } from 'virtua/solid'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { SessionHistoryMessage, WorkspaceSummaryInfo } from '../../lib/ipc'
import type { Message, ToolCard } from '../../types/session'
import { ConversationEmptyState } from './ConversationEmptyState'
import {
  formatBranchLabel,
  getTopSpacing,
  groupMessages,
  type RenderItem,
} from './conversationPaneHelpers'
import { ExtensionResponseCard } from './ExtensionResponseCard'
import { AssistantMessageGroup } from './Messages'
import { SystemMsg } from './SystemMessage'
import { UserMessage } from './UserMessage'

export { groupMessages, type RenderItem } from './conversationPaneHelpers'

type TaskStatus = 'running' | 'done' | 'error'

type ConversationPaneProps = {
  messages: Message[]
  workspaceName: string
  workspaceSummary: WorkspaceSummaryInfo | null
  activeSessionPath: string | null
  setBottomRef: (el: HTMLDivElement) => void
  onFork?: (messageId: string) => void
  onFileClick?: (path: string) => void
  onOpenSubSession?: (taskId: string | null) => void
  onCancelTask?: (taskId: string) => Promise<void>
  resolveTaskId?: (card: ToolCard) => string | null
  resolveTaskStatus?: (taskId: string | null) => TaskStatus | null
  onOpenWorkspace?: () => void
  displayPreferences: DisplayPreferences
  isStreaming: boolean
  hasMoreHistoryBefore?: boolean
  isLoadingOlderHistory?: boolean
  onLoadOlderHistory?: () => void
  /** Set to a message/entry id to scroll the conversation to that message. */
  scrollToMessageId?: string | null
}

export const ConversationPane: Component<ConversationPaneProps> = (props) => {
  // Reconcile by stable id so streaming deltas update groups in-place without unmounting.
  const [items, setItems] = createStore<RenderItem[]>([])
  createTrackedEffect(() => {
    setItems(reconcile(groupMessages(props.messages), 'id'))
  })

  let listRef: VListHandle | undefined
  const [showScrollBtn, setShowScrollBtn] = createSignal(false)
  const [isAtBottom, setIsAtBottom] = createSignal(true)
  let scrollingToBottom = false
  let scrollToBottomTimer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => {
    if (scrollToBottomTimer) clearTimeout(scrollToBottomTimer)
  })

  const scrollToBottomIndex = (smooth = false) => {
    const lastIndex = items.length - 1
    if (!listRef || lastIndex < 0) return
    listRef.scrollToIndex(lastIndex, { align: 'end', smooth })
  }

  const updateScrollState = () => {
    if (!listRef) return
    const dist = listRef.scrollSize - listRef.scrollOffset - listRef.viewportSize
    if (scrollingToBottom) {
      if (dist <= 80) {
        scrollingToBottom = false
        setIsAtBottom(true)
        setShowScrollBtn(false)
      }
      return
    }
    setShowScrollBtn(dist > 280)
    if (dist < 80) setIsAtBottom(true)
    else if (dist > 120) setIsAtBottom(false)
  }

  const handleListResize = () => {
    if (isAtBottom() && !scrollingToBottom) scrollToBottomIndex(false)
    updateScrollState()
  }

  const handleScrollEnd = () => {
    scrollingToBottom = false
    updateScrollState()
  }

  createTrackedEffect(() => {
    void props.messages.length
    if (!isAtBottom()) return
    queueMicrotask(() => {
      if (!isAtBottom()) return
      scrollToBottomIndex(false)
      updateScrollState()
    })
  })

  createTrackedEffect(() => {
    void props.activeSessionPath
    setIsAtBottom(true)
    queueMicrotask(() => {
      scrollToBottomIndex(false)
      updateScrollState()
    })
  })

  createTrackedEffect(() => {
    if (props.isStreaming) setIsAtBottom(true)
  })

  createTrackedEffect(() => {
    const rawTarget = props.scrollToMessageId
    if (!rawTarget || !listRef) return
    const targetId = rawTarget.includes(':') ? rawTarget.split(':')[0] : rawTarget
    const index = items.findIndex((item) => {
      if (item.kind === 'assistant-group') {
        return item.id === targetId || item.messages.some((m) => m.id === targetId)
      }
      return item.message.id === targetId
    })

    if (index >= 0) {
      setIsAtBottom(false)
      setShowScrollBtn(false)
      listRef.scrollToIndex(index, { align: 'start', smooth: true })
    }
  })

  createEffect(
    () => props.messages.length > 0,
    (hasMessages) => {
      if (hasMessages && listRef) queueMicrotask(updateScrollState)
    }
  )

  const scrollToBottom = () => {
    scrollingToBottom = true
    setIsAtBottom(true)
    setShowScrollBtn(false)
    scrollToBottomIndex(true)
    if (scrollToBottomTimer) clearTimeout(scrollToBottomTimer)
    scrollToBottomTimer = setTimeout(() => {
      scrollingToBottom = false
      updateScrollState()
    }, 600)
  }

  const activeAssistantGroupIdx = createMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) {
      const entry = items[i]
      if (!entry) continue
      if (entry.kind === 'assistant-group') return i
      if (entry.message.role === 'user') return -1
    }
    return -1
  })

  const renderTimelineItem = (item: RenderItem, index: () => number) => {
    if (item.kind === 'assistant-group') {
      const agentStreaming = createMemo(
        () => props.isStreaming && index() === activeAssistantGroupIdx()
      )
      return (
        <AssistantMessageGroup
          messages={item.messages}
          agentStreaming={agentStreaming()}
          onFork={props.onFork}
          onFileClick={props.onFileClick}
          onOpenSubSession={props.onOpenSubSession}
          onCancelTask={props.onCancelTask}
          resolveTaskId={props.resolveTaskId}
          resolveTaskStatus={props.resolveTaskStatus}
          displayPreferences={props.displayPreferences}
        />
      )
    }

    if (item.message.role === 'system') {
      return <SystemMsg message={item.message} />
    }

    if (item.message.role === 'extension') {
      return <ExtensionResponseCard message={item.message} />
    }

    return <UserMessage message={item.message as SessionHistoryMessage} onFork={props.onFork} />
  }

  const workspacePath = createMemo(() => props.workspaceSummary?.cwd ?? props.workspaceName)
  const branchLabel = createMemo(() => formatBranchLabel(props.workspaceSummary?.branch))
  const lastModifiedAt = createMemo(() => props.workspaceSummary?.lastModifiedAt ?? null)

  return (
    <div class="conversation-wrap">
      <div style={{ display: 'none' }} ref={props.setBottomRef} />

      <div class="conversation-scroll">
        <Show when={props.displayPreferences.showSessionProgressBar && props.isStreaming}>
          <div class="session-progress-bar" role="status" aria-label="Session is working" />
        </Show>

        <Show
          when={props.messages.length > 0}
          fallback={
            <ConversationEmptyState
              workspacePath={workspacePath()}
              branchLabel={branchLabel()}
              lastModifiedAt={lastModifiedAt()}
              onOpenWorkspace={props.onOpenWorkspace}
            />
          }
        >
          <Show when={props.hasMoreHistoryBefore && props.onLoadOlderHistory}>
            <div class="history-load-more-wrap">
              <button
                type="button"
                class="history-load-more-btn"
                disabled={props.isLoadingOlderHistory}
                onClick={props.onLoadOlderHistory}
              >
                {props.isLoadingOlderHistory ? 'Loading older messages…' : 'Load older messages'}
              </button>
            </div>
          </Show>

          <VList
            class="message-list"
            style={{ height: '100%' }}
            data={items}
            bufferSize={300}
            onScroll={updateScrollState}
            onScrollEnd={handleScrollEnd}
            onResize={handleListResize}
            ref={listRef}
          >
            {(item, index) => (
              <div
                class="message-list-item"
                style={{
                  'padding-top': `${getTopSpacing(items, index())}px`,
                }}
              >
                {renderTimelineItem(item, index)}
              </div>
            )}
          </VList>
        </Show>
      </div>

      <Show when={showScrollBtn()}>
        <button
          type="button"
          class="scroll-to-bottom-btn"
          onClick={scrollToBottom}
          title="Scroll to bottom"
        >
          <ArrowDown size={13} />
        </button>
      </Show>
    </div>
  )
}
