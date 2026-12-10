import { Plus } from '@/lib/icons'
import { createMemo, createSignal, createTrackedEffect, For, Show } from 'solid-js'
import { useColorScheme } from '../lib/colorScheme'
import type { NewFileLineComment } from '../lib/fileLineComments'
import { ensureHighlighter, highlightCodeLines } from '../lib/shiki'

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
  const [commentLine, setCommentLine] = createSignal<number | null>(null)
  const [commentText, setCommentText] = createSignal('')
  let containerRef: HTMLDivElement | undefined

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
    setCommentLine(null)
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

  const openComment = (lineNum: number) => {
    setCommentLine(lineNum)
    setCommentText('')
  }

  const submitComment = (lineNum: number) => {
    const trimmed = commentText().trim()
    if (!trimmed || !props.onAddLineComment) return
    props.onAddLineComment({
      path: props.relativePath,
      startLine: lineNum,
      endLine: lineNum,
      side: 'current',
      source: 'file',
      comment: trimmed,
      snippet: rawLines()[lineNum - 1] ?? '',
    })
    setCommentLine(null)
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
          const isCommenting = () => commentLine() === lineNum

          return (
            <>
              <div
                class={`fv-code-line${isHit() ? ' fv-code-line--hit' : ''}${isActiveHit() ? ' fv-code-line--hit-active' : ''}`}
                data-ln={lineNum}
              >
                <span class="fv-code-gutter">
                  <Show when={props.onAddLineComment}>
                    <button
                      type="button"
                      class="fv-code-line-add"
                      title={`Comment on line ${lineNum}`}
                      aria-label={`Comment on line ${lineNum}`}
                      onClick={() => openComment(lineNum)}
                    >
                      <Plus size={11} strokeWidth={2.4} />
                    </button>
                  </Show>
                  <span class="fv-code-ln">{lineNum}</span>
                </span>
                <code class="fv-code-text" innerHTML={lineHtml()} />
              </div>

              <Show when={isCommenting()}>
                <form
                  class="fv-code-comment-box"
                  onSubmit={(event) => {
                    event.preventDefault()
                    submitComment(lineNum)
                  }}
                >
                  <textarea
                    class="fv-code-comment-input"
                    rows={2}
                    placeholder={`Comment on ${props.filename}:${lineNum}…`}
                    value={commentText()}
                    onInput={(e) => setCommentText(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation()
                        setCommentLine(null)
                      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault()
                        submitComment(lineNum)
                      }
                    }}
                  />
                  <div class="fv-code-comment-actions">
                    <button type="button" class="fv-tb-btn" onClick={() => setCommentLine(null)}>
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
              </Show>
            </>
          )
        }}
      </For>
    </div>
  )
}
