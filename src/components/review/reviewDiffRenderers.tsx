import {
  FileDiff,
  type FileDiffOptions,
  parseDiffFromFile,
  parsePatchFiles,
  type SelectedLineRange,
} from '@pierre/diffs'
import { DiffTruncatedNote } from '../git/DiffTruncatedNote'
import { createMemo, createTrackedEffect, onCleanup } from 'solid-js'
import type { AgentReviewChange, GitFileDiff } from '../../lib/ipc'
import { type ResolvedColorScheme, useColorScheme } from '../../lib/colorScheme'
import { sameGitFileDiff } from './reviewCardHelpers'
import { installReviewContentLineSelection } from './reviewContentLineSelection'
import { applyReviewDiffTheme } from './reviewDiffTheme'
import {
  createReviewHoverCommentUtility,
  type ReviewHoveredLine,
} from './reviewHoverCommentUtility'

export type DiffStyle = 'unified' | 'split'

export interface DiffRenderHandlers {
  onLineSelected?: (range: SelectedLineRange | null) => void
  onLineSelectionEnd?: (range: SelectedLineRange | null) => void
  onLineNumberClick?: (range: SelectedLineRange | null) => void
  onHoverCommentSelect?: (range: SelectedLineRange) => void
  onInstance?: (instance: FileDiff<undefined> | null) => void
}

export function diffOptions(
  diffStyle: DiffStyle,
  handlers: DiffRenderHandlers = {},
  colorScheme: ResolvedColorScheme = 'dark'
): FileDiffOptions<undefined, undefined> {
  return {
    diffStyle,
    theme: colorScheme === 'light' ? 'pierre-light' : 'pierre-dark',
    themeType: colorScheme,
    preferredHighlighter: 'shiki-js',
    disableFileHeader: true,
    disableLineNumbers: false,
    overflow: 'wrap',
    diffIndicators: 'bars',
    disableBackground: false,
    hunkSeparators: 'line-info-basic',
    collapsedContextThreshold: 6,
    expansionLineCount: 120,
    lineDiffType: 'word-alt',
    maxLineDiffLength: 1000,
    tokenizeMaxLineLength: 1000,
    lineHoverHighlight: 'line',
    enableLineSelection: true,
    enableGutterUtility: true,
    renderGutterUtility: (getHoveredLine) =>
      createReviewHoverCommentUtility({
        label: 'Add comment',
        getHoveredLine: () => getHoveredLine() as ReviewHoveredLine | undefined,
        onSelect: (range) => handlers.onHoverCommentSelect?.(range),
      }),
    onLineSelected: (range) => handlers.onLineSelected?.(range),
    onLineSelectionEnd: (range) => handlers.onLineSelectionEnd?.(range),
    onLineNumberClick: (props) => {
      const data = props as
        | { lineNumber?: number; annotationSide?: 'additions' | 'deletions' }
        | undefined
      handlers.onLineNumberClick?.(
        data?.lineNumber
          ? {
              start: data.lineNumber,
              end: data.lineNumber,
              side: data.annotationSide ?? 'additions',
            }
          : null
      )
    },
    onPostRender: (node, instance) => {
      applyReviewDiffTheme(node)
      installReviewContentLineSelection(node, instance, {
        onLineSelected: (range) => handlers.onLineSelected?.(range),
        onLineSelectionEnd: (range) => handlers.onLineSelectionEnd?.(range),
      })
    },
  }
}

export function AgentDiffRenderer(props: {
  change: AgentReviewChange
  diffStyle: DiffStyle
  handlers: DiffRenderHandlers
}) {
  let containerRef!: HTMLDivElement
  let diffInstance: FileDiff<undefined> | null = null
  let lastChange: AgentReviewChange | null = null
  let lastStyle: DiffStyle | null = null
  let lastScheme: ResolvedColorScheme | null = null
  let showingFallback = false
  const colorScheme = useColorScheme()

  createTrackedEffect(() => {
    const change = props.change
    const style = props.diffStyle
    const scheme = colorScheme()
    if (!containerRef) return
    if (
      diffInstance &&
      !showingFallback &&
      lastChange &&
      lastChange.id === change.id &&
      lastChange.path === change.path &&
      lastChange.beforeContent === change.beforeContent &&
      lastChange.afterContent === change.afterContent &&
      lastChange.diff === change.diff &&
      lastStyle === style &&
      lastScheme === scheme
    ) {
      return
    }
    try {
      if (showingFallback) {
        containerRef.replaceChildren()
        showingFallback = false
      }
      // Omit static cacheKey so in-place hunk updates under the same change.id never hit stale ASTs.
      const fileDiff = parseDiffFromFile(
        { name: change.path, contents: change.beforeContent ?? '' },
        { name: change.path, contents: change.afterContent ?? '' }
      )
      if (!diffInstance) {
        diffInstance = new FileDiff(diffOptions(style, props.handlers, scheme))
      } else {
        diffInstance.setOptions(diffOptions(style, props.handlers, scheme))
      }
      diffInstance.render({ fileDiff, containerWrapper: containerRef, forceRender: true })
      lastChange = change
      lastStyle = style
      lastScheme = scheme
      props.handlers.onInstance?.(diffInstance)
    } catch {
      diffInstance?.cleanUp()
      diffInstance = null
      lastChange = null
      showingFallback = true
      containerRef.textContent = change.diff || 'Unable to render diff.'
      props.handlers.onInstance?.(null)
    }
  })

  onCleanup(() => {
    diffInstance?.cleanUp()
    diffInstance = null
  })

  return <div ref={containerRef!} class="review-diff-renderer" />
}

export function GitDiffRenderer(props: {
  path: string
  state:
    | { status: 'loading' | 'loaded' | 'error'; diff?: GitFileDiff | null; message?: string }
    | undefined
  diffStyle: DiffStyle
  handlers: DiffRenderHandlers
}) {
  let containerRef!: HTMLDivElement
  let diffInstance: FileDiff<undefined> | null = null
  let lastRenderedDiff: GitFileDiff | null = null
  let lastStyle: DiffStyle | null = null
  let lastScheme: ResolvedColorScheme | null = null
  let showingFallback = false
  const colorScheme = useColorScheme()

  const showFallback = (text: string) => {
    diffInstance?.cleanUp()
    diffInstance = null
    lastRenderedDiff = null
    showingFallback = true
    containerRef.textContent = text
    props.handlers.onInstance?.(null)
  }

  createTrackedEffect(() => {
    const state = props.state
    const style = props.diffStyle
    const scheme = colorScheme()
    if (!containerRef) return
    if (!state || state.status === 'loading') {
      showFallback('Loading diff…')
      return
    }
    if (state.status === 'error') {
      showFallback(state.message ?? 'Unable to load diff.')
      return
    }
    const diff = state.diff
    if (!diff) {
      showFallback('No diff available.')
      return
    }
    if (
      diffInstance &&
      !showingFallback &&
      lastRenderedDiff &&
      sameGitFileDiff(lastRenderedDiff, diff) &&
      lastStyle === style &&
      lastScheme === scheme
    ) {
      return
    }
    try {
      if (showingFallback) {
        containerRef.replaceChildren()
        showingFallback = false
      }
      // Omit static cacheKey so live diff revalidations for the same path never render stale tokens.
      const fileDiff =
        diff.oldContent !== undefined && diff.newContent !== undefined
          ? parseDiffFromFile(
              { name: diff.path, contents: diff.oldContent },
              { name: diff.path, contents: diff.newContent }
            )
          : parsePatchFiles(diff.rawPatch)[0]?.files[0]
      if (!fileDiff) {
        showFallback('No diff available.')
        return
      }
      if (!diffInstance) {
        diffInstance = new FileDiff(diffOptions(style, props.handlers, scheme))
      } else {
        diffInstance.setOptions(diffOptions(style, props.handlers, scheme))
      }
      diffInstance.render({ fileDiff, containerWrapper: containerRef, forceRender: true })
      lastRenderedDiff = diff
      lastStyle = style
      lastScheme = scheme
      props.handlers.onInstance?.(diffInstance)
    } catch {
      showFallback(diff.rawPatch || 'Unable to render diff.')
    }
  })

  onCleanup(() => {
    diffInstance?.cleanUp()
    diffInstance = null
  })

  const truncatedFromBytes = createMemo(() =>
    props.state?.status === 'loaded' ? props.state.diff?.truncatedFromBytes : undefined
  )
  const truncatedKind = createMemo<'untracked' | 'diff'>(() =>
    props.state?.status === 'loaded' && props.state.diff?.rawPatch ? 'diff' : 'untracked'
  )

  return (
    <>
      <DiffTruncatedNote bytes={truncatedFromBytes()} kind={truncatedKind()} />
      <div ref={containerRef!} class="review-diff-renderer" />
    </>
  )
}
