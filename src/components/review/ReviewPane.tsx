import { createTrackedEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { type ReviewGitDiffState, useReviewGitActions } from '../../hooks/useReviewGitActions'
import type { FileLineComment, NewFileLineComment } from '../../lib/fileLineComments'
import type { AgentReviewChange, GitChangedFile } from '../../lib/ipc'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import type { DiffScope } from '../git/DiffScopeSwitcher'
import { ReviewFileCard } from './ReviewFileCard'
import {
  buildAgentReviewItems,
  buildGitReviewItems,
  normalizeReviewPath,
  scrollReviewPathIntoView,
} from './reviewCardHelpers'
import { ReviewPaneToolbar, type ReviewSource } from './ReviewPaneToolbar'
import type { DiffStyle } from './reviewDiffRenderers'

interface AgentReviewController {
  changes: AgentReviewChange[]
  error: string | null
  keep: (id: string) => Promise<void>
  revert: (id: string) => Promise<void>
  keepHunk: (id: string, index: number) => Promise<void>
  revertHunk: (id: string, index: number) => Promise<void>
  revertAll: () => Promise<void>
  clear: () => Promise<void>
}

export interface ReviewGitSelection {
  path: string
  nonce: number
}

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
  const [gitFiles, setGitFiles] = createSignal<GitChangedFile[]>([])
  const [gitDiffs, setGitDiffs] = createSignal<Record<string, ReviewGitDiffState>>({})
  const [gitLoading, setGitLoading] = createSignal(false)
  const [gitError, setGitError] = createSignal<string | null>(null)
  const [activeCommentPath, setActiveCommentPath] = createSignal<string | null>(null)
  const [pendingFocusPath, setPendingFocusPath] = createSignal<string | null>(null)
  let listRef: HTMLDivElement | undefined

  const agentItems = createMemo(() => buildAgentReviewItems(props.agentReview.changes))
  const gitItems = createMemo(() => buildGitReviewItems(gitFiles()))

  const items = createMemo(() => (props.source === 'last-turn' ? agentItems() : gitItems()))
  const hasItems = createMemo(() => items().length > 0)
  const lastTurnCount = createMemo(() => props.agentReview.changes.length)

  createTrackedEffect(() => {
    void props.gitSyncVersion
    if (props.source !== 'git' || !props.cwd) return
    let active = true
    setGitLoading(true)
    setGitError(null)
    window.openpi.git
      .getStatus(props.cwd)
      .then((status) => {
        if (!active) return
        setGitFiles(status?.files ?? [])
        setGitDiffs({})
      })
      .catch((err) => {
        if (active) setGitError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (active) setGitLoading(false)
      })
    const unsub = window.openpi.git.onStatusChanged?.((status) => {
      if (!active) return
      setGitFiles(status?.files ?? [])
      setGitDiffs({})
    })
    return () => {
      active = false
      unsub?.()
    }
  })

  createTrackedEffect(() => {
    const selection = props.requestedGitSelection
    const rawPath = selection?.path ?? props.requestedGitPath
    if (!rawPath) return
    const path = normalizeReviewPath(rawPath, props.cwd)
    if (!path) return
    props.onSourceChange('git')
    const alreadyReady = untrack(
      () => props.source === 'git' && !gitLoading() && items().some((i) => i.path === path)
    )
    setPendingFocusPath(alreadyReady ? null : path)
    setExpandedPaths(new Set([path]))
    scrollReviewPathIntoView(listRef, path)
    if (selection) props.onConsumeRequestedGitSelection?.()
  })

  createTrackedEffect(() => {
    const currentItems = items()
    const loading = props.source === 'git' && gitLoading()
    const pending = untrack(pendingFocusPath)
    if (loading && (currentItems.length === 0 || pending !== null)) return
    const available = new Set(currentItems.map((item) => item.path))
    if (pending !== null) {
      setPendingFocusPath(null)
      if (available.has(pending)) {
        setExpandedPaths(new Set([pending]))
        scrollReviewPathIntoView(listRef, pending)
        return
      }
    }
    setExpandedPaths((current) => {
      const next = new Set([...current].filter((path) => available.has(path)))
      if (next.size === 0 && currentItems[0]) next.add(currentItems[0].path)
      return next
    })
  })

  const ensureGitDiff = (path: string) => {
    if (props.source !== 'git') return
    const existing = untrack(gitDiffs)[path]
    if (existing && existing.status !== 'error') return
    setGitDiffs((prev) => ({ ...prev, [path]: { status: 'loading' } }))
    window.openpi.git
      .getDiff(path, props.cwd)
      .then((diff) => setGitDiffs((prev) => ({ ...prev, [path]: { status: 'loaded', diff } })))
      .catch((err) =>
        setGitDiffs((prev) => ({
          ...prev,
          [path]: {
            status: 'error',
            message: err instanceof Error ? err.message : String(err),
          },
        }))
      )
  }

  createTrackedEffect(() => {
    if (props.source !== 'git') return
    for (const path of expandedPaths()) ensureGitDiff(path)
  })

  const togglePath = (path: string) => {
    setPendingFocusPath(null)
    setExpandedPaths((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
    ensureGitDiff(path)
  }

  const isRemote = createMemo(() => isRemoteWorkspaceKey(props.cwd))
  const gitActions = useReviewGitActions({
    cwd: () => props.cwd,
    setGitFiles,
    setGitDiffs,
    onGitMutated: props.onGitMutated,
  })

  const activateComments = (path: string) => {
    setActiveCommentPath(path)
    void props.ensureFileContent(path)
  }

  const collapseAll = () => {
    setPendingFocusPath(null)
    setExpandedPaths(new Set<string>())
  }
  const expandAll = () => {
    setPendingFocusPath(null)
    setExpandedPaths(new Set(items().map((item) => item.path)))
  }
  const allCollapsed = createMemo(() => expandedPaths().size === 0)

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
        onToggleExpandAll={() => (allCollapsed() ? expandAll() : collapseAll())}
        onKeepAll={() => void props.agentReview.clear()}
        onRevertAll={confirmRevertAll}
        changesRailOpen={props.changesRailOpen}
        onToggleChangesRail={props.onToggleChangesRail}
        changeCount={props.changeCount}
      />

      <Show when={props.agentReview.error && props.source === 'last-turn'}>
        {(error) => <div class="review-error">{error()}</div>}
      </Show>
      <Show when={gitError() && props.source === 'git'}>
        {(error) => <div class="review-error">{error()}</div>}
      </Show>

      <div class="review-file-list" ref={listRef}>
        <Show when={!gitLoading()} fallback={<div class="review-empty">Loading git changes…</div>}>
          <Show
            when={items().length > 0}
            fallback={<div class="review-empty">No changes to review</div>}
          >
            <For each={items()}>
              {(item) => (
                <div data-review-path={item.path}>
                  <ReviewFileCard
                    item={item}
                    source={props.source}
                    expanded={expandedPaths().has(item.path)}
                    diffStyle={diffStyle()}
                    gitDiffState={gitDiffs()[item.path]}
                    onToggle={() => togglePath(item.path)}
                    onActivateComments={() => activateComments(item.path)}
                    isCommentActive={activeCommentPath() === item.path}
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
                    isStaged={item.gitFile?.staged ?? false}
                    onStageFile={
                      isRemote() ? undefined : () => gitActions.handleStageFile(item.path)
                    }
                    onUnstageFile={
                      isRemote() ? undefined : () => gitActions.handleUnstageFile(item.path)
                    }
                    onRevertFile={
                      isRemote() ? undefined : () => gitActions.handleRevertFile(item.path)
                    }
                    onStageHunk={
                      isRemote()
                        ? undefined
                        : (patch) => gitActions.handleStageHunk(item.path, patch)
                    }
                    onUnstageHunk={
                      isRemote()
                        ? undefined
                        : (patch) => gitActions.handleUnstageHunk(item.path, patch)
                    }
                    onRevertHunk={
                      isRemote()
                        ? undefined
                        : (patch) => gitActions.handleRevertHunk(item.path, patch)
                    }
                  />
                </div>
              )}
            </For>
          </Show>
        </Show>
      </div>
    </section>
  )
}
