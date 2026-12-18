import type { FileDiff } from '@pierre/diffs'
import { Check, ChevronDown, ChevronRight } from '@/lib/icons'
import { createTrackedEffect, createMemo, createSignal, Show, untrack } from 'solid-js'
import {
  type ReviewLineAnnotationMeta,
  useReviewLineComments,
} from '../../hooks/useReviewLineComments'
import type { FileLineComment, NewFileLineComment } from '../../lib/fileLineComments'
import type { ReviewSeenStatus } from '../../lib/reviewSeenState'
import type { DiffScope } from '../git/DiffScopeSwitcher'
import { GitHunkActions } from '../git/GitHunkActions'
import { ReviewAnnotationList } from './ReviewAnnotationList'
import { ReviewFileDelta } from './ReviewFileDelta'
import { ReviewHunkActions } from './ReviewHunkActions'
import {
  type GitDiffState,
  rangeContainsLine,
  type ReviewItem,
  type ReviewSource,
} from './reviewCardHelpers'
import {
  AgentDiffRenderer,
  type DiffRenderHandlers,
  type DiffStyle,
  GitDiffRenderer,
} from './reviewDiffRenderers'

export interface ReviewFileCardProps {
  item: ReviewItem
  source: ReviewSource
  expanded: boolean
  diffStyle: DiffStyle
  gitDiffState: GitDiffState | undefined
  onToggle: () => void
  onActivateComments: () => void
  isCommentActive: boolean
  onKeep: (id: string) => Promise<void>
  onRevert: (id: string) => Promise<void>
  /** Hunk-level review of the last-turn diff (index-based; main owns the snapshots). */
  onKeepReviewHunk: (id: string, index: number) => Promise<void>
  onRevertReviewHunk: (id: string, index: number) => Promise<void>
  comments: FileLineComment[]
  onAddComment: (comment: NewFileLineComment) => void
  onRemoveComment: (id: string) => void
  fileContentFor: (path: string) => string | null
  ensureFileContent: (path: string) => Promise<string | null>
  /* Phase 3: hunk-level git actions */
  diffScope?: DiffScope
  isStaged?: boolean
  onStageFile?: () => void | Promise<void>
  onUnstageFile?: () => void | Promise<void>
  onRevertFile?: () => void | Promise<void>
  onStageHunk?: (hunkPatch: string) => void | Promise<void>
  onUnstageHunk?: (hunkPatch: string) => void | Promise<void>
  onRevertHunk?: (hunkPatch: string) => void | Promise<void>
  seenStatus?: ReviewSeenStatus
  onToggleSeen?: () => void
}

export function ReviewFileCard(props: ReviewFileCardProps) {
  const [diffInstance, setDiffInstance] = createSignal<FileDiff<undefined> | null>(null)
  const loadedGitDiff = createMemo(() => {
    if (props.gitDiffState?.status === 'loaded') return props.gitDiffState.diff
    return null
  })
  const controller = useReviewLineComments({
    filePath: untrack(() => props.item.path),
    fileContent: () => {
      if (props.isCommentActive) {
        const fromFile = props.fileContentFor(props.item.path)
        if (fromFile) return fromFile
      }
      // Fallback: use the diff content already loaded for the review view.
      // The diff view always has the full new/old content for line extraction.
      const diff = loadedGitDiff()
      return diff?.newContent ?? diff?.oldContent ?? null
    },
    comments: () => props.comments,
    onAdd: props.onAddComment,
    onRemove: props.onRemoveComment,
  })

  const handlers: DiffRenderHandlers = {
    onInstance: setDiffInstance,
    onLineSelected: (range) => {
      props.onActivateComments()
      if (range) {
        void props.ensureFileContent(props.item.path).then(() => {
          controller.handleLineSelected(range)
        })
        return
      }
      controller.handleLineSelected(range)
    },
    onLineSelectionEnd: (range) => {
      props.onActivateComments()
      if (!range) controller.clearDraft()
    },
    onLineNumberClick: (range) => {
      props.onActivateComments()
      if (range) {
        void props.ensureFileContent(props.item.path).then(() => {
          controller.handleLineSelected(range)
        })
      }
    },
    onHoverCommentSelect: (range) => {
      props.onActivateComments()
      void props.ensureFileContent(props.item.path).then(() => {
        const current = controller.draft()
        if (current && rangeContainsLine(current.range, range)) {
          controller.handleLineSelected(current.range)
          return
        }
        controller.handleLineSelected(range)
      })
    },
  }

  // Sync Pierre's selection to the controller's draft so the selected
  // line(s) are highlighted in the diff.
  createTrackedEffect(() => {
    const instance = diffInstance()
    const draft = controller.draft()
    if (!props.expanded || !instance) return
    if (draft) {
      instance.setSelectedLines(draft.range)
    } else {
      instance.setSelectedLines(null)
    }
  })

  const metaByLine = createMemo(() => {
    const map = new Map<string, ReviewLineAnnotationMeta>()
    for (const a of controller.annotations()) {
      const side = a.side ?? 'additions'
      map.set(`${side}:${a.lineNumber}`, a.metadata)
    }
    return map
  })

  return (
    <article
      class={`review-file-card${props.expanded ? ' is-expanded' : ''}${props.seenStatus === 'seen' ? ' is-seen' : ''}`}
    >
      <div class="review-file-row">
        <button
          type="button"
          class="review-file-row-toggle"
          onClick={props.onToggle}
          aria-expanded={props.expanded ? 'true' : 'false'}
        >
          <span class="review-file-chevron">
            <Show when={props.expanded} fallback={<ChevronRight size={13} />}>
              <ChevronDown size={13} />
            </Show>
          </span>
          <span class="review-file-path">{props.item.path}</span>
          <Show when={props.seenStatus === 'new' || props.seenStatus === 'updated'}>
            <span class={`review-seen-badge is-${props.seenStatus}`}>
              {props.seenStatus === 'new' ? 'New' : 'Updated'}
            </span>
          </Show>
          <span class={`review-file-status is-${props.item.statusLabel.toLowerCase()}`}>
            {props.item.statusLabel}
          </span>
          <ReviewFileDelta item={props.item} loadedDiff={loadedGitDiff()} />
        </button>
        <Show when={props.onToggleSeen}>
          {(onToggleSeen) => (
            <button
              type="button"
              class={`review-seen-btn${props.seenStatus === 'seen' ? ' is-seen' : ''}`}
              aria-pressed={props.seenStatus === 'seen' ? 'true' : 'false'}
              title={props.seenStatus === 'seen' ? 'Mark file as unreviewed' : 'Mark file as seen'}
              onClick={() => onToggleSeen()()}
            >
              <Check size={11} />
              <span>{props.seenStatus === 'seen' ? 'Seen' : 'Mark seen'}</span>
            </button>
          )}
        </Show>
      </div>

      <Show when={props.expanded}>
        <div class="review-file-expanded">
          <Show when={props.source === 'last-turn' && props.item.agentChange}>
            {(change) => (
              <>
                <div class="review-file-actions">
                  <button
                    type="button"
                    class="review-toolbar-btn"
                    onClick={() => void props.onKeep(change().id)}
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    class="review-toolbar-btn is-danger"
                    onClick={() => void props.onRevert(change().id)}
                  >
                    Revert
                  </button>
                </div>
                <Show when={change().hunks.length > 1}>
                  <ReviewHunkActions
                    change={change()}
                    onKeepHunk={(index) => props.onKeepReviewHunk(change().id, index)}
                    onRevertHunk={(index) => props.onRevertReviewHunk(change().id, index)}
                  />
                </Show>
                <AgentDiffRenderer
                  change={change()}
                  diffStyle={props.diffStyle}
                  handlers={handlers}
                />
                <ReviewAnnotationList
                  annotations={controller.annotations()}
                  metaByLine={metaByLine}
                  onSaveDraft={controller.saveDraft}
                  onCancelDraft={controller.clearDraft}
                  onRemoveComment={(id) => props.onRemoveComment(id)}
                />
              </>
            )}
          </Show>
          <Show when={props.source === 'git'}>
            <Show when={loadedGitDiff() && props.onStageHunk}>
              <div class="diff-git-actions">
                <GitHunkActions
                  diff={loadedGitDiff()!}
                  scope={props.diffScope ?? (props.isStaged ? 'staged' : 'unstaged')}
                  isStaged={props.isStaged ?? false}
                  confirm={(action, detail) => window.confirm(`${action}\n\n${detail}`)}
                  onStageFile={() => props.onStageFile?.()}
                  onUnstageFile={() => props.onUnstageFile?.()}
                  onRevertFile={() => props.onRevertFile?.()}
                  onStageHunk={(patch) => props.onStageHunk?.(patch)}
                  onUnstageHunk={(patch) => props.onUnstageHunk?.(patch)}
                  onRevertHunk={(patch) => props.onRevertHunk?.(patch)}
                />
              </div>
            </Show>
            <GitDiffRenderer
              path={props.item.path}
              state={props.gitDiffState}
              diffStyle={props.diffStyle}
              handlers={handlers}
            />
            <ReviewAnnotationList
              annotations={controller.annotations()}
              metaByLine={metaByLine}
              onSaveDraft={controller.saveDraft}
              onCancelDraft={controller.clearDraft}
              onRemoveComment={(id) => props.onRemoveComment(id)}
            />
          </Show>
        </div>
      </Show>
    </article>
  )
}
