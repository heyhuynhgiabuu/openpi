import {
  CheckCircle2,
  CircleAlert,
  Clock3,
  FilePen,
  FolderOpen,
  GitBranch,
  Globe,
  Loader2,
  MessageCircle,
  Search,
  ShieldAlert,
  Terminal,
} from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { isInlineSubagentGate, pendingExtensionUiRequests } from '../../lib/extensionUiStore'
import type { OpenPiSubagentNode, TodoListFile } from '../../lib/ipc'
import type { OverviewSectionKey, OverviewSectionsVisibility } from '../../lib/overviewSections'
import type { OverviewSessionSummary } from '../../lib/overviewSessionSummary'
import { OverviewSessionSections } from './OverviewSessionSections'
import { OverviewTodos } from './OverviewTodos'
import {
  isSubagentFailed,
  isSubagentWorking,
  subagentDisplayName,
  subagentTooltip,
} from '../../lib/subagentDisplay'

export {
  DEFAULT_OVERVIEW_SECTIONS,
  OVERVIEW_SECTION_ITEMS,
  type OverviewSectionKey,
  type OverviewSectionsVisibility,
} from '../../lib/overviewSections'
export { isSubagentFailed, isSubagentWorking, subagentDisplayName }

const COMPLETED_PAGE_SIZE = 12

export interface RightPanelOverviewProps {
  activeRootConversationId?: number | null
  changeCount: number | null
  reviewChangeCount: number
  subagents: readonly OpenPiSubagentNode[]
  todoFiles?: TodoListFile[]
  isStreaming?: boolean
  sessionSummary?: OverviewSessionSummary
  visibleSections?: Partial<OverviewSectionsVisibility>
  onOpenReview: () => void
  onOpenFiles: () => void
  onOpenChanges: () => void
  onOpenHistory: () => void
  onOpenFileSearch: () => void
  onOpenTerminal?: () => void
  onOpenBrowser?: () => void
  onOpenSideQuestion?: () => void
  onOpenSubagent: (childConversationId: number) => void
  onOpenFile?: (relPath: string) => void
  onOpenExternal?: (url: string) => void
}

export function RightPanelOverview(props: RightPanelOverviewProps) {
  const blockedChildIds = createMemo(() => {
    const rootId = props.activeRootConversationId ?? null
    const ids = new Set<number>()
    for (const req of pendingExtensionUiRequests()) {
      if (isInlineSubagentGate(req, rootId) && req.context?.conversationId !== undefined) {
        ids.add(req.context.conversationId)
      }
    }
    return ids
  })
  const isNodeBlocked = (node: OpenPiSubagentNode) =>
    node.childConversationIds.some((id) => blockedChildIds().has(id))
  const inspectableSubagents = createMemo(() =>
    props.subagents.filter((node) => node.childConversationIds.length > 0)
  )
  const workingSubagents = createMemo(() =>
    inspectableSubagents().filter((node) => isSubagentWorking(node))
  )
  const completedSubagents = createMemo(() =>
    inspectableSubagents()
      .filter((node) => !isSubagentWorking(node))
      .slice()
      .sort((a, b) => {
        const timeA = a.completedAt ?? a.startedAt ?? 0
        const timeB = b.completedAt ?? b.startedAt ?? 0
        return timeB - timeA || b.taskId - a.taskId
      })
  )
  const [showAllCompleted, setShowAllCompleted] = createSignal(false)
  const visibleCompletedSubagents = createMemo(() =>
    showAllCompleted() ? completedSubagents() : completedSubagents().slice(0, COMPLETED_PAGE_SIZE)
  )
  const hiddenCompletedCount = createMemo(() =>
    Math.max(0, completedSubagents().length - COMPLETED_PAGE_SIZE)
  )
  const showSection = (key: OverviewSectionKey) => props.visibleSections?.[key] !== false

  return (
    <div class="rp-overview">
      <div class="rp-overview-group" role="list" aria-label="Workspace surfaces">
        <Show when={showSection('review')}>
          <button type="button" class="rp-overview-item" onClick={props.onOpenReview}>
            <FilePen size={14} class="rp-overview-icon" />
            <span class="rp-overview-label">Review</span>
            <Show when={props.reviewChangeCount > 0}>
              <span class="rp-badge">{props.reviewChangeCount}</span>
            </Show>
          </button>
        </Show>

        <Show when={showSection('files')}>
          <div class="rp-overview-row">
            <button type="button" class="rp-overview-item" onClick={props.onOpenFiles}>
              <FolderOpen size={14} class="rp-overview-icon" />
              <span class="rp-overview-label">Files</span>
            </button>
            <button
              type="button"
              class="rp-overview-icon-btn"
              onClick={props.onOpenFileSearch}
              title="Quick open file (⌘P)"
              aria-label="Quick open file"
            >
              <Search size={13} />
            </button>
          </div>
        </Show>

        <Show when={showSection('changes')}>
          <button type="button" class="rp-overview-item" onClick={props.onOpenChanges}>
            <GitBranch size={14} class="rp-overview-icon" />
            <span class="rp-overview-label">Changes</span>
            <Show when={props.changeCount && props.changeCount > 0}>
              <span class="rp-badge">{props.changeCount}</span>
            </Show>
          </button>
        </Show>

        <Show when={showSection('history')}>
          <button type="button" class="rp-overview-item" onClick={props.onOpenHistory}>
            <Clock3 size={14} class="rp-overview-icon" />
            <span class="rp-overview-label">History</span>
          </button>
        </Show>

        <Show when={props.onOpenTerminal && showSection('terminal')}>
          <button type="button" class="rp-overview-item" onClick={() => props.onOpenTerminal?.()}>
            <Terminal size={14} class="rp-overview-icon" />
            <span class="rp-overview-label">Terminal</span>
          </button>
        </Show>

        <Show when={props.onOpenBrowser && showSection('browser')}>
          <button type="button" class="rp-overview-item" onClick={() => props.onOpenBrowser?.()}>
            <Globe size={14} class="rp-overview-icon" />
            <span class="rp-overview-label">Browser</span>
          </button>
        </Show>

        <Show when={props.onOpenSideQuestion && showSection('sideQuestion')}>
          <button
            type="button"
            class="rp-overview-item"
            onClick={() => props.onOpenSideQuestion?.()}
          >
            <MessageCircle size={14} class="rp-overview-icon" />
            <span class="rp-overview-label">Side Question</span>
          </button>
        </Show>
      </div>

      <Show when={showSection('todos')}>
        <OverviewTodos
          todoFiles={props.todoFiles}
          isStreaming={props.isStreaming}
          onOpenFile={props.onOpenFile}
        />
      </Show>

      <Show when={showSection('subagents')}>
        <section class="rp-overview-section" aria-label="Subagents">
          <div class="rp-overview-section-header">
            <span>Subagents</span>
            <Show when={inspectableSubagents().length > 0}>
              <span class="rp-overview-count">{inspectableSubagents().length}</span>
            </Show>
          </div>

          <Show
            when={inspectableSubagents().length > 0}
            fallback={<div class="rp-overview-empty">No subagents in this session</div>}
          >
            <div class="rp-overview-subagent-list">
              <For each={workingSubagents()}>
                {(node) => {
                  const blocked = () => isNodeBlocked(node)
                  return (
                    <button
                      type="button"
                      class={`rp-overview-subagent is-working${blocked() ? ' is-blocked' : ''}`}
                      title={subagentTooltip(node)}
                      onClick={() => {
                        const targetId =
                          node.childConversationIds.find((id) => blockedChildIds().has(id)) ??
                          node.childConversationIds[0]
                        if (targetId !== undefined) props.onOpenSubagent(targetId)
                      }}
                    >
                      <Show
                        when={blocked()}
                        fallback={<Loader2 size={13} class="rp-overview-spinner" />}
                      >
                        <ShieldAlert size={13} class="rp-overview-attention-icon" />
                      </Show>
                      <span class="rp-overview-subagent-name">{subagentDisplayName(node)}</span>
                      <Show when={blocked()}>
                        <span class="rp-overview-attention-pill">blocked</span>
                      </Show>
                      <Show when={!blocked() && node.background}>
                        <span class="rp-overview-bg-pill">bg</span>
                      </Show>
                    </button>
                  )
                }}
              </For>
              <For each={visibleCompletedSubagents()}>
                {(node) => {
                  const childId = node.childConversationIds[0]
                  const failed = isSubagentFailed(node)
                  return (
                    <button
                      type="button"
                      class={`rp-overview-subagent${failed ? ' is-failed' : ''}`}
                      title={subagentTooltip(node)}
                      onClick={() => {
                        if (childId !== undefined) props.onOpenSubagent(childId)
                      }}
                    >
                      <Show
                        when={failed}
                        fallback={<CheckCircle2 size={13} class="rp-overview-done-icon" />}
                      >
                        <CircleAlert size={13} class="rp-overview-fail-icon" />
                      </Show>
                      <span class="rp-overview-subagent-name">{subagentDisplayName(node)}</span>
                      <Show when={node.background}>
                        <span class="rp-overview-bg-pill">bg</span>
                      </Show>
                    </button>
                  )
                }}
              </For>
              <Show when={hiddenCompletedCount() > 0}>
                <button
                  type="button"
                  class="rp-overview-show-more"
                  onClick={() => setShowAllCompleted((v) => !v)}
                >
                  {showAllCompleted()
                    ? 'Show fewer'
                    : `Show ${hiddenCompletedCount()} more subagent${hiddenCompletedCount() === 1 ? '' : 's'}`}
                </button>
              </Show>
            </div>
          </Show>
        </section>
      </Show>

      <Show when={props.sessionSummary}>
        {(summary) => (
          <OverviewSessionSections
            summary={summary()}
            visibleSections={props.visibleSections}
            onOpenFile={props.onOpenFile}
            onOpenExternal={props.onOpenExternal}
          />
        )}
      </Show>
    </div>
  )
}
