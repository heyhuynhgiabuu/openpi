import { Plus } from '@/lib/icons'
import { createMemo, createSignal, createTrackedEffect, For, onSettled, Show } from 'solid-js'
import { resolveSelectedCodeLines, type CodeLineRange } from '../lib/codeSelectionLines'
import { useColorScheme } from '../lib/colorScheme'
import { formatCompactLineRange, type NewFileLineComment } from '../lib/fileLineComments'
import { OPEN_DIALOG_SELECTOR, overlaysOpen } from '../lib/overlayState'
import { ensureHighlighter, highlightCodeLines } from '../lib/shiki'

const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable="true"]'

export interface CodePreviewProps {
  relativePath: string
  filename: string
  contents: string
  searchHitLines?: Set<number>
  activeSearchLine?: number | null
  onAddLineComment?: (comment: NewFileLineComment) => void
}

export function CodePreview(props: CodePreviewProps) {
  const colorScheme = useColorScheme()
  const [highlighterReady, setHighlighterReady] = createSignal(false)
  const [commentRange, setCommentRange] = createSignal<CodeLineRange | null>(null)
  const [commentText, setCommentText] = createSignal('')
  let containerRef: HTMLDivElement | undefined
  let commentInputRef: HTMLTextAreaElement | undefined

  createTrackedEffect(() => {
    let cancelled = false
    void ensureHighlighter()
      .then(() => {
        if (!cancelled) setHighlighterReady(true)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  })

  createTrackedEffect(() => {
    void props.relativePath
    setCommentRange(null)
    setCommentText('')
  })

  const rawLines = createMemo(() => props.contents.split('\n'))
  const lineNumbers = createMemo(() =>
    Array.from({ length: rawLines().length }, (_, idx) => idx + 1)
  )

  const highlightedLines = createMemo(() => {
    void colorScheme()
    void highlighterReady()
    return highlightCodeLines(props.contents, props.filename)
  })

  createTrackedEffect(() => {
    const targetLine = props.activeSearchLine
    if (!targetLine || !containerRef) return
    const row = containerRef.querySelector<HTMLElement>(`[data-ln="${targetLine}"]`)
    if (row && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'center' })
    }
  })

  const openCommentRange = (range: CodeLineRange) => {
    setCommentRange(range)
    setCommentText('')
    requestAnimationFrame(() => {
      commentInputRef?.focus()
    })
  }

  onSettled(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!props.onAddLineComment) return
      if (event.repeat || event.isComposing || event.defaultPrevented) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key !== 'c' && event.key !== 'C') return
      if (!containerRef || Boolean(containerRef.closest('[hidden]'))) return
      if (overlaysOpen() || Boolean(document.querySelector(OPEN_DIALOG_SELECTOR))) return
      const target = event.target
      const activeEl = document.activeElement
      if (
        (target instanceof Element && target.closest(EDITABLE_SELECTOR)) ||
        (activeEl instanceof Element && activeEl.closest(EDITABLE_SELECTOR))
      ) {
        return
      }
      const range = resolveSelectedCodeLines(containerRef, window.getSelection())
      if (!range) return
      event.preventDefault()
      openCommentRange(range)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  const submitComment = (range: CodeLineRange) => {
    const trimmed = commentText().trim()
    if (!trimmed || !props.onAddLineComment) return
    props.onAddLineComment({
      path: props.relativePath,
      startLine: range.startLine,
      endLine: range.endLine,
      side: 'current',
      source: 'file',
      comment: trimmed,
      snippet: rawLines()
        .slice(range.startLine - 1, range.endLine)
        .join('\n'),
    })
    setCommentRange(null)
    setCommentText('')
  }

  return (
    <div
      ref={(el) => {
        containerRef = el
      }}
      class="fv-code-lines"
      role="region"
      aria-label={`Code preview: ${props.filename}`}
    >
      <For each={lineNumbers()}>
        {(lineNum) => {
          const lineHtml = () => highlightedLines()[lineNum - 1] || '&nbsp;'
          const isHit = () => Boolean(props.searchHitLines?.has(lineNum))
          const isActiveHit = () => props.activeSearchLine === lineNum
          const isInCommentRange = () => {
            const range = commentRange()
            return Boolean(range && lineNum >= range.startLine && lineNum <= range.endLine)
          }
          const activeCommentRange = () => {
            const range = commentRange()
            return range && range.endLine === lineNum ? range : null
          }

          return (
            <>
              <div
                class={`fv-code-line${isHit() ? ' fv-code-line--hit' : ''}${isActiveHit() ? ' fv-code-line--hit-active' : ''}${isInCommentRange() ? ' fv-code-line--comment-range' : ''}`}
                data-ln={lineNum}
              >
                <span class="fv-code-gutter">
                  <Show when={props.onAddLineComment}>
                    <button
                      type="button"
                      class="fv-code-line-add"
                      title={`Comment on line ${lineNum}`}
                      aria-label={`Comment on line ${lineNum}`}
                      onClick={() => openCommentRange({ startLine: lineNum, endLine: lineNum })}
                    >
                      <Plus size={11} strokeWidth={2.4} />
                    </button>
                  </Show>
                  <span class="fv-code-ln">{lineNum}</span>
                </span>
                <code class="fv-code-text" innerHTML={lineHtml()} />
              </div>

              <Show when={activeCommentRange()}>
                {(getRange) => (
                  <form
                    class="fv-code-comment-box"
                    onSubmit={(event) => {
                      event.preventDefault()
                      submitComment(getRange())
                    }}
                  >
                    <textarea
                      ref={(el) => {
                        commentInputRef = el
                      }}
                      class="fv-code-comment-input"
                      rows={2}
                      placeholder={`Comment on ${props.filename}:${formatCompactLineRange(getRange().startLine, getRange().endLine)}…`}
                      value={commentText()}
                      onInput={(e) => setCommentText(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.stopPropagation()
                          setCommentRange(null)
                        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                          e.preventDefault()
                          submitComment(getRange())
                        }
                      }}
                    />
                    <div class="fv-code-comment-actions">
                      <button type="button" class="fv-tb-btn" onClick={() => setCommentRange(null)}>
                        Cancel
                      </button>
                      <button
                        type="submit"
                        class="fv-code-comment-submit"
                        disabled={!commentText().trim()}
                      >
                        Add comment
                      </button>
                    </div>
                  </form>
                )}
              </Show>
            </>
          )
        }}
      </For>
    </div>
  )
}
