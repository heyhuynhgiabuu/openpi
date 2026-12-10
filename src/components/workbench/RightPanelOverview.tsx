import {
  CheckCircle2,
  Clock3,
  FilePen,
  FolderOpen,
  GitBranch,
  Loader2,
  MessageCircle,
  Search,
} from '@/lib/icons'
import { createMemo, For, Show } from 'solid-js'
import type { OpenPiSubagentNode } from '../../lib/ipc'

export interface RightPanelOverviewProps {
  changeCount: number | null
  reviewChangeCount: number
  subagents: readonly OpenPiSubagentNode[]
  onOpenReview: () => void
  onOpenFiles: () => void
  onOpenChanges: () => void
  onOpenHistory: () => void
  onOpenFileSearch: () => void
  onOpenSideQuestion?: () => void
  onOpenSubagent: (childConversationId: number) => void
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
    (node.kind.startsWith('openpi.subagent.')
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
    inspectableSubagents().filter((node) => !isSubagentWorking(node))
  )

  return (
    <div class="rp-overview">
      <div class="rp-overview-group" role="list" aria-label="Workspace surfaces">
        <button type="button" class="rp-overview-item" onClick={props.onOpenReview}>
          <FilePen size={14} class="rp-overview-icon" />
          <span class="rp-overview-label">Review</span>
          <Show when={props.reviewChangeCount > 0}>
            <span class="rp-badge">{props.reviewChangeCount}</span>
          </Show>
        </button>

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

        <button type="button" class="rp-overview-item" onClick={props.onOpenChanges}>
          <GitBranch size={14} class="rp-overview-icon" />
          <span class="rp-overview-label">Changes</span>
          <Show when={props.changeCount && props.changeCount > 0}>
            <span class="rp-badge">{props.changeCount}</span>
          </Show>
        </button>

        <button type="button" class="rp-overview-item" onClick={props.onOpenHistory}>
          <Clock3 size={14} class="rp-overview-icon" />
          <span class="rp-overview-label">History</span>
        </button>

        <Show when={props.onOpenSideQuestion}>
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
                      onClick={() => {
                        if (childId !== undefined) props.onOpenSubagent(childId)
                      }}
                    >
                      <Loader2 size={13} class="rp-overview-spinner" />
                      <span class="rp-overview-subagent-name">{subagentDisplayName(node)}</span>
                    </button>
                  )
                }}
              </For>
            </div>
          </Show>

          <Show when={completedSubagents().length > 0}>
            <div class="rp-overview-subheading">Completed</div>
            <div class="rp-overview-subagent-list">
              <For each={completedSubagents()}>
                {(node) => {
                  const childId = node.childConversationIds[0]
                  return (
                    <button
                      type="button"
                      class="rp-overview-subagent"
                      onClick={() => {
                        if (childId !== undefined) props.onOpenSubagent(childId)
                      }}
                    >
                      <CheckCircle2 size={13} class="rp-overview-done-icon" />
                      <span class="rp-overview-subagent-name">{subagentDisplayName(node)}</span>
                    </button>
                  )
                }}
              </For>
            </div>
          </Show>
        </Show>
      </section>
    </div>
  )
}
