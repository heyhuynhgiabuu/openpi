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
  Terminal,
} from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import type { OpenPiSubagentNode, TodoListFile } from '../../lib/ipc'
import type { OverviewSectionKey, OverviewSectionsVisibility } from '../../lib/overviewSections'
import type { OverviewSessionSummary } from '../../lib/overviewSessionSummary'
import { OverviewSessionSections } from './OverviewSessionSections'
import { OverviewTodos } from './OverviewTodos'

export {
  DEFAULT_OVERVIEW_SECTIONS,
  OVERVIEW_SECTION_ITEMS,
  type OverviewSectionKey,
  type OverviewSectionsVisibility,
} from '../../lib/overviewSections'

const COMPLETED_PAGE_SIZE = 6

export interface RightPanelOverviewProps {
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

export function isSubagentFailed(node: OpenPiSubagentNode): boolean {
  return node.status === 'failed' || node.status === 'aborted'
}

export function isSubagentWorking(node: OpenPiSubagentNode): boolean {
  if (node.abortRequested) return false
  if (node.childStatus === 'running') return true
  return (
    node.status === 'running' ||
    node.status === 'pending' ||
    node.status === 'waiting' ||
    node.status === 'completing'
  )
}

export function subagentDisplayName(node: OpenPiSubagentNode): string {
  const childId = node.childConversationIds[0]
  return (
    node.name ??
    node.preset ??
    node.taskPreview ??
    (node.kind.startsWith('openpi.subagent.') &&
    node.kind !== 'openpi.subagent.foreground' &&
    node.kind !== 'openpi.subagent.anchor'
      ? node.kind.slice('openpi.subagent.'.length)
      : childId !== undefined
        ? `Subagent #${childId}`
        : `Task #${node.taskId}`)
  )
}

export function RightPanelOverview(props: RightPanelOverviewProps) {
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
            <Show when={workingSubagents().length > 0}>
              <div class="rp-overview-subheading">Working</div>
              <div class="rp-overview-subagent-list">
                <For each={workingSubagents()}>
                  {(node) => {
                    const childId = node.childConversationIds[0]
                    return (
                      <button
                        type="button"
                        class="rp-overview-subagent is-working"
                        title={node.taskPreview ?? subagentDisplayName(node)}
                        onClick={() => {
                          if (childId !== undefined) props.onOpenSubagent(childId)
                        }}
                      >
                        <Loader2 size={13} class="rp-overview-spinner" />
                        <span class="rp-overview-subagent-name">{subagentDisplayName(node)}</span>
                        <Show when={node.background}>
                          <span class="rp-overview-bg-pill">bg</span>
                        </Show>
                      </button>
                    )
                  }}
                </For>
              </div>
            </Show>

            <Show when={completedSubagents().length > 0}>
              <div class="rp-overview-subheading">Completed</div>
              <div class="rp-overview-subagent-list">
                <For each={visibleCompletedSubagents()}>
                  {(node) => {
                    const childId = node.childConversationIds[0]
                    const failed = isSubagentFailed(node)
                    return (
                      <button
                        type="button"
                        class={`rp-overview-subagent${failed ? ' is-failed' : ''}`}
                        title={node.taskPreview ?? subagentDisplayName(node)}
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
