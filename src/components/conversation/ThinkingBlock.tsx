import { ChevronRight } from '@/lib/icons'
import { createMemo, createSignal, createTrackedEffect, Show } from 'solid-js'
import { MarkdownContent } from './MarkdownContent'
import { formatWorkDuration } from './worklogChunks'

export function ThinkingBlock(props: {
  text: string
  streaming?: boolean
  durationMs?: number
  show: boolean
  onFileClick?: (path: string) => void
}) {
  const [elapsedMs, setElapsedMs] = createSignal(0)
  createTrackedEffect(() => {
    if (!props.streaming || !props.show) return
    const startedAt = Date.now()
    setElapsedMs(0)
    const tick = setInterval(() => setElapsedMs(Date.now() - startedAt), 1_000)
    return () => clearInterval(tick)
  })

  const heading = createMemo(() => {
    const ms = elapsedMs()
    if (props.streaming) {
      return ms >= 1_000 ? `Thinking for ${formatWorkDuration(ms)}` : 'Thinking…'
    }
    const thinkingMs = props.durationMs ?? (ms >= 1_000 ? ms : undefined)
    if (thinkingMs !== undefined && thinkingMs > 0) {
      return `Thought for ${formatWorkDuration(thinkingMs)}`
    }
    return 'Thought'
  })

  return (
    <Show when={props.show}>
      <details class={`thinking-block${props.streaming ? ' is-streaming' : ' is-complete'}`}>
        <summary class="thinking-summary">
          <span class={props.streaming ? 'shimmer-text' : undefined}>{heading()}</span>
          <ChevronRight size={13} class="thinking-chevron" aria-hidden="true" />
        </summary>
        <div class="thinking-body">
          <MarkdownContent
            text={props.text}
            streaming={props.streaming}
            onFileClick={props.onFileClick}
          />
        </div>
      </details>
    </Show>
  )
}
