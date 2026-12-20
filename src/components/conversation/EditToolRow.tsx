import { ChevronDown, ChevronRight, CircleAlert, Loader2 } from '@/lib/icons'
import { type Component, createMemo, createSignal, createTrackedEffect, For, Show } from 'solid-js'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import { FileIcon } from '../../lib/fileIcons'
import type { ToolCard } from '../../types/session'
import {
  extractDiffStats,
  extractEditPairs,
  extractFilePath,
  extractWriteLines,
} from './toolCardHelpers'
import { extractErrorHint } from './webToolHelpers'

type EditToolRowProps = {
  card: ToolCard
  shimmerActive?: boolean
  onFileClick?: (relativePath: string) => void
  onOpenDiff?: (relativePath: string) => void
  displayPreferences: DisplayPreferences
}

export const EditToolRow: Component<EditToolRowProps> = (props) => {
  const [open, setOpen] = createSignal(props.displayPreferences.expandEditToolParts)
  const [manualToggle, setManualToggle] = createSignal(false)

  // Auto-switch between split (wide) and unified (narrow) diff view
  const [diffWidth, setDiffWidth] = createSignal(0)
  // A signal, not a plain variable: the container mounts only when the card opens, often after
  // the effect first ran, and the effect must re-run then to attach the observer.
  const [diffContainerEl, setDiffContainerEl] = createSignal<HTMLDivElement>()
  createTrackedEffect(() => {
    const el = diffContainerEl()
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) setDiffWidth(e.contentRect.width)
    })
    ro.observe(el)
    return () => ro.disconnect()
  })
  const diffMode = () => (diffWidth() >= 500 ? 'split' : 'unified')

  // Sync preference → open state, but only while the user hasn't manually toggled this card
  createTrackedEffect(() => {
    if (!manualToggle()) setOpen(props.displayPreferences.expandEditToolParts)
  })

  const filePath = () => extractFilePath(props.card) ?? props.card.toolName
  const basename = () => filePath().replace(/\\/g, '/').split('/').pop() ?? filePath()
  const isWrite = () => props.card.toolName === 'write'
  const pairs = () => (isWrite() ? [] : extractEditPairs(props.card))
  const writeLines = () => (isWrite() ? extractWriteLines(props.card) : [])
  const stats = createMemo(() => extractDiffStats(props.card))
  const actionLabel = () => (isWrite() && stats().created ? 'Created' : 'Edited')
  const errorHint = createMemo(() =>
    props.card.isError ? extractErrorHint(props.card.output ?? '') : null
  )

  const hasContent = () =>
    isWrite()
      ? writeLines().length > 0
      : pairs().some((pair) => pair.old || pair.new) || !!props.card.output

  const toggleOpen = () => {
    setManualToggle(true)
    setOpen((v) => !v)
  }

  return (
    <div class={`tool-row${props.card.isError ? ' is-error' : ''}`}>
      <div class={`tool-ran-header${props.shimmerActive === true ? ' tool-ran-streaming' : ''}`}>
        <Show when={props.card.isError && !props.card.streaming}>
          <CircleAlert size={13} class="tool-row-icon is-error" aria-hidden="true" />
        </Show>
        <Show when={props.card.streaming}>
          <Loader2 size={13} class="tool-row-icon is-running" aria-hidden="true" />
        </Show>
        <span class="tool-ran-label">{actionLabel()}</span>
        <button
          type="button"
          class="tool-file-pill"
          title={filePath()}
          onClick={() => props.onFileClick?.(filePath())}
        >
          <FileIcon name={basename()} size={13} />
          <span class="tool-file-path">{basename()}</span>
        </button>
        <Show when={props.card.isError && !props.card.streaming}>
          <span class="tool-failed-pill">Failed</span>
          <Show when={errorHint()}>{(hint) => <span class="tool-error-hint">{hint()}</span>}</Show>
        </Show>
        <Show when={!props.card.streaming && (stats().added > 0 || stats().removed > 0)}>
          <button
            type="button"
            class="tool-diff-stats-btn"
            title="Open Diff"
            aria-label="Open Diff"
            onClick={() => {
              if (props.onOpenDiff) props.onOpenDiff(filePath())
              else toggleOpen()
            }}
          >
            <Show when={stats().added > 0}>
              <span class="diff-stat-add">+{stats().added}</span>
            </Show>
            <Show when={stats().removed > 0}>
              <span class="diff-stat-rem">-{stats().removed}</span>
            </Show>
          </button>
        </Show>

        <Show when={!props.card.streaming}>
          <button
            type="button"
            class="tool-expand-btn"
            aria-expanded={open() ? 'true' : 'false'}
            aria-label={open() ? 'Collapse inline diff' : 'Expand inline diff'}
            onClick={toggleOpen}
          >
            <span class="tool-chevron" data-open={open()} aria-hidden="true">
              <Show when={open()} fallback={<ChevronRight size={13} />}>
                <ChevronDown size={13} />
              </Show>
            </span>
          </button>
        </Show>
      </div>

      <Show when={open()}>
        <div class="tool-output-connector">
          <Show when={!hasContent()}>
            <pre class="edit-output">{props.card.output}</pre>
          </Show>
          <Show when={hasContent()}>
            <div class="tool-diff-view" ref={setDiffContainerEl}>
              <Show when={isWrite()}>
                <For each={writeLines()}>
                  {(line) => (
                    <div class="diff-line diff-added">
                      <span class="diff-prefix" aria-hidden="true">
                        +
                      </span>
                      <span class="diff-text">{line}</span>
                    </div>
                  )}
                </For>
              </Show>

              <Show when={!isWrite() && diffMode() === 'unified'}>
                <For each={pairs()}>
                  {(pair, pairIndex) => (
                    <div class="diff-pair">
                      <For each={pair.old.split('\n')}>
                        {(line) => (
                          <div class="diff-line diff-removed">
                            <span class="diff-prefix" aria-hidden="true">
                              -
                            </span>
                            <span class="diff-text">{line}</span>
                          </div>
                        )}
                      </For>
                      <For each={pair.new.split('\n')}>
                        {(line) => (
                          <div class="diff-line diff-added">
                            <span class="diff-prefix" aria-hidden="true">
                              +
                            </span>
                            <span class="diff-text">{line}</span>
                          </div>
                        )}
                      </For>
                      <Show when={pairIndex() < pairs().length - 1}>
                        <div class="diff-pair-sep" />
                      </Show>
                    </div>
                  )}
                </For>
              </Show>

              <Show when={!isWrite() && diffMode() === 'split'}>
                <For each={pairs()}>
                  {(pair, pairIndex) => (
                    <div class="diff-pair">
                      <div class="diff-split-body">
                        <div class="diff-split-side diff-split-old">
                          <For each={pair.old.split('\n')}>
                            {(line) => (
                              <div class="diff-line diff-removed">
                                <span class="diff-prefix" aria-hidden="true">
                                  -
                                </span>
                                <span class="diff-text">{line}</span>
                              </div>
                            )}
                          </For>
                        </div>

                        <div class="diff-split-side diff-split-new">
                          <For each={pair.new.split('\n')}>
                            {(line) => (
                              <div class="diff-line diff-added">
                                <span class="diff-prefix" aria-hidden="true">
                                  +
                                </span>
                                <span class="diff-text">{line}</span>
                              </div>
                            )}
                          </For>
                        </div>
                      </div>
                      <Show when={pairIndex() < pairs().length - 1}>
                        <div class="diff-pair-sep" />
                      </Show>
                    </div>
                  )}
                </For>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  )
}
