import { createTrackedEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { useReviewGitActions } from '../../hooks/useReviewGitActions'
import { useReviewGitState } from '../../hooks/useReviewGitState'
import { useReviewSeen } from '../../hooks/useReviewSeen'
import type { FileLineComment, NewFileLineComment } from '../../lib/fileLineComments'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import type { DiffScope } from '../git/DiffScopeSwitcher'
import { ReviewFileCard } from './ReviewFileCard'
import {
  type AgentReviewController,
  buildAgentReviewItems,
  buildGitReviewItems,
  normalizeReviewPath,
  type ReviewGitSelection,
  sameStringSet,
  scrollReviewPathIntoView,
} from './reviewCardHelpers'
import { ReviewPaneToolbar, type ReviewSource } from './ReviewPaneToolbar'
import type { DiffStyle } from './reviewDiffRenderers'

export type { ReviewGitSelection } from './reviewCardHelpers'

interface ReviewPaneProps {
  cwd: string
  source: ReviewSource
  onSourceChange: (source: ReviewSource) => void
  agentReview: AgentReviewController
  requestedGitPath?: string | null
  requestedGitSelection?: ReviewGitSelection | null
  onConsumeRequestedGitSelection?: () => void
  gitSyncVersion?: number
  changesRailOpen?: boolean
  onToggleChangesRail?: () => void
  changeCount?: number | null
  onGitMutated?: () => void
  comments: FileLineComment[]
  onAddComment: (comment: NewFileLineComment) => void
  onRemoveComment: (id: string) => void
  fileContentFor: (path: string) => string | null
  ensureFileContent: (path: string) => Promise<string | null>
  /* Phase 3: diff scope for hunk action visibility */
  diffScope?: DiffScope
}

export function ReviewPane(props: ReviewPaneProps) {
  const [diffStyle, setDiffStyle] = createSignal<DiffStyle>('unified')
  const [expandedPaths, setExpandedPaths] = createSignal<Set<string>>(new Set())
  const [activeCommentPath, setActiveCommentPath] = createSignal<string | null>(null)
  const [pendingFocusPath, setPendingFocusPath] = createSignal<string | null>(null)
  let listRef: HTMLDivElement | undefined

  const gitState = useReviewGitState({
    cwd: () => props.cwd,
    source: () => props.source,
    gitSyncVersion: () => props.gitSyncVersion,
    expandedPaths,
  })

  const agentItems = createMemo(() => buildAgentReviewItems(props.agentReview.changes))
  const gitItems = createMemo(() => buildGitReviewItems(gitState.gitFiles()))

  const items = createMemo(() => (props.source === 'last-turn' ? agentItems() : gitItems()))
  const hasItems = createMemo(() => items().length > 0)
  const lastTurnCount = createMemo(() => props.agentReview.changes.length)
  const seen = useReviewSeen({
    cwd: () => props.cwd,
    source: () => props.source,
    items,
    gitDiffs: gitState.gitDiffs,
    ensureGitDiff: gitState.ensureGitDiff,
  })

  const focusRequestedGitPath = (rawPath: string) => {
    const path = normalizeReviewPath(
      rawPath,
      untrack(() => props.cwd)
    )
    if (!path) return
    props.onSourceChange('git')
    untrack(() => seen.revealPath(path))
    const ready = untrack(
      () => props.source === 'git' && !gitState.gitLoading() && items().some((i) => i.path === path)
    )
    setPendingFocusPath(ready ? null : path)
    setExpandedPaths(new Set([path]))
    scrollReviewPathIntoView(listRef, path)
  }

  createTrackedEffect(() => {
    const selection = props.requestedGitSelection
    if (!selection) return
    focusRequestedGitPath(selection.path)
    props.onConsumeRequestedGitSelection?.()
  })

  createTrackedEffect(() => {
    const rawPath = props.requestedGitPath
    if (!rawPath || untrack(() => props.requestedGitSelection)) return
    focusRequestedGitPath(rawPath)
  })

  createTrackedEffect(() => {
    const currentItems = items()
    const loading = props.source === 'git' && gitState.gitLoading()
    const pending = untrack(pendingFocusPath)
    if (loading && (currentItems.length === 0 || pending !== null)) return
    const available = new Set(currentItems.map((item) => item.path))
    if (pending !== null) {
      if (available.has(pending)) {
        setPendingFocusPath(null)
        untrack(() => seen.revealPath(pending))
        setExpandedPaths(new Set([pending]))
        scrollReviewPathIntoView(listRef, pending)
        return
      }
      if (currentItems.length === 0) return
      setPendingFocusPath(null)
    }
    setExpandedPaths((current) => {
      const next = new Set([...current].filter((path) => available.has(path)))
      if (next.size === 0 && currentItems[0]) next.add(currentItems[0].path)
      return sameStringSet(current, next) ? current : next
    })
  })

  createTrackedEffect(() => {
    if (props.source !== 'git') return
    for (const path of expandedPaths()) gitState.ensureGitDiff(path)
  })

  const togglePath = (path: string) => {
    setPendingFocusPath(null)
    let expanding = false
    setExpandedPaths((current) => {
      const next = new Set(current)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
        expanding = true
      }
      return next
    })
    if (expanding) gitState.ensureGitDiff(path)
  }

  const isRemote = createMemo(() => isRemoteWorkspaceKey(props.cwd))
  const gitActions = useReviewGitActions({
    cwd: () => props.cwd,
    refreshGitDiff: gitState.refreshGitDiff,
    refreshGitStatus: gitState.refreshGitStatus,
    onGitMutated: props.onGitMutated,
  })

  const activateComments = (path: string) => {
    setActiveCommentPath(path)
    void props.ensureFileContent(path)
  }

  const allCollapsed = createMemo(() => expandedPaths().size === 0)
  const toggleExpandAll = () => {
    setPendingFocusPath(null)
    setExpandedPaths(allCollapsed() ? new Set(items().map((item) => item.path)) : new Set<string>())
  }

  const confirmRevertAll = () => {
    const total = props.agentReview.changes.length
    if (total === 0) return
    const confirmed = window.confirm(
      `Revert all ${total} reviewed file change${total === 1 ? '' : 's'}? This restores the captured pre-agent snapshot.`
    )
    if (confirmed) void props.agentReview.revertAll()
  }

  return (
    <section class="review-pane" aria-label="Review changes">
      <ReviewPaneToolbar
        source={props.source}
        onSourceChange={props.onSourceChange}
        lastTurnCount={lastTurnCount()}
        diffStyle={diffStyle()}
        onDiffStyleChange={setDiffStyle}
        hasItems={hasItems()}
        allCollapsed={allCollapsed()}
        onToggleExpandAll={toggleExpandAll}
        onKeepAll={() => void props.agentReview.clear()}
        onRevertAll={confirmRevertAll}
        unreviewedCount={seen.unreviewedCount()}
        unreviewedOnly={seen.unreviewedOnly()}
        onToggleUnreviewedOnly={seen.toggleUnreviewedOnly}
        onMarkAllSeen={seen.markAllSeen}
        changesRailOpen={props.changesRailOpen}
        onToggleChangesRail={props.onToggleChangesRail}
        changeCount={props.changeCount}
      />

      <Show when={props.agentReview.error && props.source === 'last-turn'}>
        {(error) => <div class="review-error">{error()}</div>}
      </Show>
      <Show when={gitState.gitError() && props.source === 'git'}>
        {(error) => <div class="review-error">{error()}</div>}
      </Show>

      <div class="review-file-list" ref={listRef}>
        <Show
          when={!gitState.gitLoading()}
          fallback={<div class="review-empty">Loading git changes…</div>}
        >
          <Show
            when={seen.visibleItems().length > 0}
            fallback={
              <div class="review-empty">
                <Show
                  when={seen.unreviewedOnly() && items().length > 0}
                  fallback="No changes to review"
                >
                  <div class="review-empty-filtered">
                    <span>All changes marked seen</span>
                    <button
                      type="button"
                      class="review-toolbar-btn"
                      onClick={() => seen.setUnreviewedOnly(false)}
                    >
                      Show all
                    </button>
                  </div>
                </Show>
              </div>
            }
          >
            <For each={seen.visibleItems()} keyed={(item) => item.id}>
              {(item) => {
                const path = () => item().path
                const isExpanded = createMemo(() => expandedPaths().has(path()))
                const gitDiffState = createMemo(() => gitState.gitDiffs()[path()])
                const isCommentActive = createMemo(() => activeCommentPath() === path())
                const isStaged = createMemo(() => item().gitFile?.staged ?? false)
                return (
                  <div data-review-path={path()}>
                    <ReviewFileCard
                      item={item()}
                      source={props.source}
                      expanded={isExpanded()}
                      diffStyle={diffStyle()}
                      gitDiffState={gitDiffState()}
                      seenStatus={seen.seenStatusFor(path())}
                      onToggleSeen={() => seen.toggleSeen(path())}
                      onToggle={() => togglePath(path())}
                      onActivateComments={() => activateComments(path())}
                      isCommentActive={isCommentActive()}
                      onKeep={async (id) => props.agentReview.keep(id)}
                      onRevert={async (id) => props.agentReview.revert(id)}
                      onKeepReviewHunk={async (id, index) => props.agentReview.keepHunk(id, index)}
                      onRevertReviewHunk={async (id, index) =>
                        props.agentReview.revertHunk(id, index)
                      }
                      comments={props.comments}
                      onAddComment={props.onAddComment}
                      onRemoveComment={props.onRemoveComment}
                      fileContentFor={props.fileContentFor}
                      ensureFileContent={props.ensureFileContent}
                      diffScope={props.diffScope}
                      isStaged={isStaged()}
                      onStageFile={
                        isRemote() ? undefined : () => gitActions.handleStageFile(path())
                      }
                      onUnstageFile={
                        isRemote() ? undefined : () => gitActions.handleUnstageFile(path())
                      }
                      onRevertFile={
                        isRemote() ? undefined : () => gitActions.handleRevertFile(path())
                      }
                      onStageHunk={
                        isRemote()
                          ? undefined
                          : (patch) => gitActions.handleStageHunk(path(), patch)
                      }
                      onUnstageHunk={
                        isRemote()
                          ? undefined
                          : (patch) => gitActions.handleUnstageHunk(path(), patch)
                      }
                      onRevertHunk={
                        isRemote()
                          ? undefined
                          : (patch) => gitActions.handleRevertHunk(path(), patch)
                      }
                    />
                  </div>
                )
              }}
            </For>
          </Show>
        </Show>
      </div>
    </section>
  )
}
