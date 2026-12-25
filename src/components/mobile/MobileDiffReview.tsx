import { ArrowLeft, ChevronDown } from '@/lib/icons'
import { createMemo, createSignal, createTrackedEffect, For, Show, untrack } from 'solid-js'
import { useReviewGitActions } from '../../hooks/useReviewGitActions'
import { useReviewGitState } from '../../hooks/useReviewGitState'
import { useReviewSeen } from '../../hooks/useReviewSeen'
import type { FileLineComment, NewFileLineComment } from '../../lib/fileLineComments'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { ConfirmDialog } from '../ConfirmDialog'
import {
  type AgentReviewController,
  buildAgentReviewItems,
  buildGitReviewItems,
  normalizeReviewPath,
  type ReviewSource,
} from '../review/reviewCardHelpers'
import { ReviewFileCard } from '../review/ReviewFileCard'
import { MobileDiffFooter } from './MobileDiffFooter'
import { MobileSheet } from './MobileSheet'

export interface MobileDiffReviewProps {
  cwd: string
  agentReview: AgentReviewController
  initialPath?: string | null
  comments: FileLineComment[]
  onAddComment: (comment: NewFileLineComment) => void
  onRemoveComment: (id: string) => void
  fileContentFor: (path: string) => string | null
  ensureFileContent: (path: string) => Promise<string | null>
  onBack: () => void
}

/**
 * Strictly 1-column unified diff review for <= 768px: single active file expanded at a time,
 * native `<dialog>` file switcher, synced SQLite `Mark Seen`, and thumb-zone Keep/Revert/Prev-Next.
 */
export function MobileDiffReview(props: MobileDiffReviewProps) {
  const [source, setSource] = createSignal<ReviewSource>(
    props.agentReview.changes.length > 0 && !props.initialPath ? 'last-turn' : 'git'
  )
  const [selectedPath, setSelectedPath] = createSignal<string | null>(null)
  const [pickerOpen, setPickerOpen] = createSignal(false)
  const [commentActivePath, setCommentActivePath] = createSignal<string | null>(null)
  const [revertConfirmId, setRevertConfirmId] = createSignal<string | null>(null)

  const expandedPaths = createMemo<ReadonlySet<string>>(() => {
    const path = selectedPath()
    return path ? new Set([path]) : new Set()
  })

  const gitState = useReviewGitState({
    cwd: () => props.cwd,
    source,
    gitSyncVersion: () => undefined,
    expandedPaths,
  })

  const items = createMemo(() =>
    source() === 'last-turn'
      ? buildAgentReviewItems(props.agentReview.changes)
      : buildGitReviewItems(gitState.gitFiles())
  )
  const seen = useReviewSeen({
    cwd: () => props.cwd,
    source,
    items,
    gitDiffs: gitState.gitDiffs,
    ensureGitDiff: gitState.ensureGitDiff,
  })
  const visibleItems = () => seen.visibleItems()

  createTrackedEffect(() => {
    const raw = props.initialPath
    if (!raw) return
    const normalized = normalizeReviewPath(raw, props.cwd)
    if (!normalized) return
    setSource('git')
    untrack(() => seen.revealPath(normalized))
    setSelectedPath(normalized)
  })

  createTrackedEffect(() => {
    if (source() === 'git' && gitState.gitLoading()) return
    const list = visibleItems()
    const current = untrack(selectedPath)
    if (list.length === 0) {
      if (current !== null) setSelectedPath(null)
      return
    }
    if (!current || !list.some((i) => i.path === current)) {
      setSelectedPath(list[0]?.path ?? null)
    }
  })

  createTrackedEffect(() => {
    const path = selectedPath()
    if (source() === 'git' && path) gitState.ensureGitDiff(path)
  })

  const activeIndex = createMemo(() => {
    const path = selectedPath()
    return path ? visibleItems().findIndex((item) => item.path === path) : -1
  })
  const activeItem = createMemo(() => {
    const idx = activeIndex()
    return idx >= 0 ? (visibleItems()[idx] ?? null) : null
  })
  const activeList = createMemo(() => {
    const item = activeItem()
    return item ? [item] : []
  })
  const isRemote = createMemo(() => isRemoteWorkspaceKey(props.cwd))
  const gitActions = useReviewGitActions({
    cwd: () => props.cwd,
    refreshGitDiff: gitState.refreshGitDiff,
    refreshGitStatus: gitState.refreshGitStatus,
  })

  const stepFile = (delta: number) => {
    const list = visibleItems()
    if (list.length === 0) return
    const nextIdx = (activeIndex() + delta + list.length) % list.length
    const target = list[nextIdx]
    if (target) setSelectedPath(target.path)
  }

  return (
    <div class="mobile-surface mobile-diff" data-mobile-surface="diff">
      <header class="mobile-header">
        <button
          type="button"
          class="mobile-icon-btn"
          aria-label="Back to Live Run"
          onClick={props.onBack}
        >
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <div class="mobile-segmented" role="group" aria-label="Diff source">
          <button
            type="button"
            class={`mobile-seg-btn${source() === 'git' ? ' is-active' : ''}`}
            aria-pressed={source() === 'git' ? 'true' : 'false'}
            onClick={() => setSource('git')}
          >
            Git
          </button>
          <button
            type="button"
            class={`mobile-seg-btn${source() === 'last-turn' ? ' is-active' : ''}`}
            aria-pressed={source() === 'last-turn' ? 'true' : 'false'}
            disabled={props.agentReview.changes.length === 0}
            onClick={() => setSource('last-turn')}
          >
            Turn ({props.agentReview.changes.length})
          </button>
        </div>
        <button
          type="button"
          class={`mobile-filter-btn${seen.unreviewedOnly() ? ' is-active' : ''}`}
          aria-pressed={seen.unreviewedOnly() ? 'true' : 'false'}
          onClick={seen.toggleUnreviewedOnly}
        >
          Unseen ({seen.unreviewedCount()})
        </button>
      </header>

      <Show when={visibleItems().length > 0}>
        <button type="button" class="mobile-file-switcher" onClick={() => setPickerOpen(true)}>
          <span class="mobile-file-switcher-name">{activeItem()?.path ?? 'Select file'}</span>
          <span class="mobile-file-switcher-count">
            {activeIndex() + 1}/{visibleItems().length}
            <ChevronDown size={14} aria-hidden="true" />
          </span>
        </button>
      </Show>

      <div class="mobile-scroll-body mobile-diff-body">
        <Show when={source() === 'git' && gitState.gitError()}>
          {(err) => <div class="mobile-error-banner">{err()}</div>}
        </Show>
        <Show when={source() === 'last-turn' && props.agentReview.error}>
          {(err) => <div class="mobile-error-banner">{err()}</div>}
        </Show>
        <Show
          when={!gitState.gitLoading() || source() === 'last-turn'}
          fallback={<p class="mobile-empty-note">Loading git changes…</p>}
        >
          <For
            each={activeList()}
            keyed={(i) => `${props.cwd}:${i.id}`}
            fallback={<p class="mobile-empty-note">No changes to review.</p>}
          >
            {(item) => (
              <ReviewFileCard
                item={item()}
                source={source()}
                expanded
                diffStyle="unified"
                gitDiffState={gitState.gitDiffs()[item().path]}
                seenStatus={seen.seenStatusFor(item().path)}
                onToggleSeen={() => seen.toggleSeen(item().path)}
                onToggle={() => setPickerOpen(true)}
                onActivateComments={() => {
                  setCommentActivePath(item().path)
                  void props.ensureFileContent(item().path)
                }}
                isCommentActive={commentActivePath() === item().path}
                onKeep={async (id) => props.agentReview.keep(id)}
                onRevert={async (id) => props.agentReview.revert(id)}
                onKeepReviewHunk={async (id, index) => props.agentReview.keepHunk(id, index)}
                onRevertReviewHunk={async (id, index) => props.agentReview.revertHunk(id, index)}
                comments={props.comments}
                onAddComment={props.onAddComment}
                onRemoveComment={props.onRemoveComment}
                fileContentFor={props.fileContentFor}
                ensureFileContent={props.ensureFileContent}
                isStaged={item().gitFile?.staged ?? false}
                onStageFile={isRemote() ? undefined : () => gitActions.handleStageFile(item().path)}
                onUnstageFile={
                  isRemote() ? undefined : () => gitActions.handleUnstageFile(item().path)
                }
                onRevertFile={
                  isRemote() ? undefined : () => gitActions.handleRevertFile(item().path)
                }
                onStageHunk={
                  isRemote() ? undefined : (patch) => gitActions.handleStageHunk(item().path, patch)
                }
                onUnstageHunk={
                  isRemote()
                    ? undefined
                    : (patch) => gitActions.handleUnstageHunk(item().path, patch)
                }
                onRevertHunk={
                  isRemote()
                    ? undefined
                    : (patch) => gitActions.handleRevertHunk(item().path, patch)
                }
              />
            )}
          </For>
        </Show>
      </div>

      <Show when={activeItem()}>
        {(item) => (
          <MobileDiffFooter
            item={item()}
            source={source()}
            isSeen={seen.seenStatusFor(item().path) === 'seen'}
            canStep={visibleItems().length > 1}
            onStep={stepFile}
            onToggleSeen={() => seen.toggleSeen(item().path)}
            onKeep={(id) => void props.agentReview.keep(id)}
            onRequestRevert={setRevertConfirmId}
          />
        )}
      </Show>

      <MobileSheet open={pickerOpen()} title="Changed Files" onClose={() => setPickerOpen(false)}>
        <div class="mobile-sheet-actions">
          <For each={visibleItems()}>
            {(item) => {
              const status = () => seen.seenStatusFor(item.path)
              return (
                <button
                  type="button"
                  class={`mobile-file-option${selectedPath() === item.path ? ' is-active' : ''}`}
                  onClick={() => {
                    setSelectedPath(item.path)
                    setPickerOpen(false)
                  }}
                >
                  <span class="mobile-file-option-path">{item.path}</span>
                  <span class={`mobile-pill${status() === 'seen' ? '' : ' is-warn'}`}>
                    {status()}
                  </span>
                </button>
              )
            }}
          </For>
        </div>
      </MobileSheet>

      <ConfirmDialog
        open={revertConfirmId() !== null}
        title="Revert file change?"
        message="Restore the pre-agent snapshot for this file?"
        confirmLabel="Revert"
        onConfirm={() => {
          const id = revertConfirmId()
          setRevertConfirmId(null)
          if (id) void props.agentReview.revert(id)
        }}
        onCancel={() => setRevertConfirmId(null)}
      />
    </div>
  )
}
