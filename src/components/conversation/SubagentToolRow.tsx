import { CheckCircle2, ChevronRight, CircleAlert, Loader2, Square } from '@/lib/icons'
import { type Component, createMemo, createSignal, createTrackedEffect, Show } from 'solid-js'
import { attachBottomScrollFade, updateBottomScrollFade } from '../../lib/scrollFade'
import {
  capitalizeSubagentName,
  formatSubagentModelBadge,
  summarizeSubagentTask,
} from '../../lib/subagentDisplay'
import type { ToolCard } from '../../types/session'
import { MarkdownContent } from './MarkdownContent'

const RESULT_PREVIEW_CHARS = 8000

export interface SubagentToolRowProps {
  card: ToolCard
  onOpenSubSession?: (sessionRef: string | null) => void
  onCancelTask?: (taskRef: string) => Promise<void>
}

function readString(obj: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = obj?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readConvId(obj: Record<string, unknown> | undefined): number | null {
  const value = obj?.conversationId
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function verbForTool(toolName: string, pending: boolean): string {
  switch (toolName) {
    case 'subagent_message':
      return pending ? 'Messaging' : 'Messaged'
    case 'subagent_stop':
      return pending ? 'Stopping' : 'Stopped'
    case 'subagent_list':
      return pending ? 'Checking' : 'Checked'
    default:
      return pending ? 'Starting' : 'Started'
  }
}

export const SubagentToolRow: Component<SubagentToolRowProps> = (props) => {
  const [expandedFull, setExpandedFull] = createSignal(false)
  const [notice, setNotice] = createSignal<string | null>(null)
  const [replyBodyEl, setReplyBodyEl] = createSignal<HTMLDivElement | undefined>(undefined)

  const convId = createMemo(() => readConvId(props.card.details))
  const name = createMemo(
    () => readString(props.card.details, 'name') ?? readString(props.card.args, 'name')
  )
  const title = createMemo(
    () => readString(props.card.details, 'title') ?? readString(props.card.args, 'title')
  )
  const preset = createMemo(
    () => readString(props.card.details, 'preset') ?? readString(props.card.args, 'preset')
  )
  const modelLabel = createMemo(() =>
    formatSubagentModelBadge(
      readString(props.card.details, 'model'),
      readString(props.card.details, 'thinkingLevel')
    )
  )
  const detailStatus = createMemo(() => readString(props.card.details, 'status'))
  const isBackground = () => props.card.toolName === 'subagent_spawn'

  const status = createMemo<'pending' | 'completed' | 'failed' | 'aborted'>(() => {
    if (props.card.isError) return 'failed'
    if (detailStatus() === 'aborted') return 'aborted'
    if (detailStatus() === 'failed') return 'failed'
    if (props.card.streaming) return 'pending'
    if (detailStatus() === 'starting' || detailStatus() === 'running') return 'aborted'
    return 'completed'
  })

  const rawTask = createMemo(
    () =>
      readString(props.card.details, 'task') ??
      readString(props.card.args, 'task') ??
      readString(props.card.args, 'message')
  )

  const shortTask = createMemo(() => {
    const raw = rawTask()
    if (!raw) return undefined
    const first = raw.split(/\r?\n/)[0]?.trim() ?? ''
    if (!first) return undefined
    return first.length > 72 ? `${first.slice(0, 71).trimEnd()}…` : first
  })

  const primaryLabel = createMemo(() => {
    const t = title()
    if (t) return capitalizeSubagentName(t)
    const n = name()
    if (n) return capitalizeSubagentName(n)
    const task = rawTask()
    const summary = task ? summarizeSubagentTask(task) : undefined
    const fallback = props.card.toolName === 'subagent_list' ? 'Subagents' : 'Subagent'
    return capitalizeSubagentName(summary ?? preset() ?? fallback)
  })

  const replyHeading = createMemo(() => {
    if (props.card.toolName === 'subagent_list') return 'Subagents list'
    if (props.card.toolName === 'subagent_message' || props.card.toolName === 'subagent_stop') {
      const n = name()
      return n ? `Result · ${capitalizeSubagentName(n)}` : 'Result'
    }
    const label = primaryLabel()
    const p = preset()
    if (p && capitalizeSubagentName(p).toLowerCase() !== label.toLowerCase()) {
      return `Message from ${label} (${p})`
    }
    return `Message from ${label}`
  })

  const canOpen = () => Boolean(convId() !== null && props.onOpenSubSession)
  const canStop = () =>
    Boolean(
      isBackground() &&
      props.onCancelTask &&
      (name() || convId() !== null) &&
      !props.card.isError &&
      status() !== 'failed' &&
      status() !== 'aborted'
    )

  const openInspector = () => {
    const id = convId()
    if (id !== null) props.onOpenSubSession?.(`durable://${id}`)
  }

  const stopSubagent = async (event: MouseEvent) => {
    event.stopPropagation()
    if (!props.onCancelTask) return
    const targetName = name()
    const id = convId()
    const ref =
      id !== null
        ? `durable-subagent:id:${id}`
        : targetName
          ? `durable-subagent:name:${targetName}`
          : null
    if (!ref) return
    const displayTarget = targetName ? capitalizeSubagentName(targetName) : `#${id}`
    if (!window.confirm(`Stop background subagent "${displayTarget}"?`)) return
    setNotice('Stopping…')
    try {
      await props.onCancelTask(ref)
      setNotice('Stopped.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const result = () => props.card.output?.trim() ?? ''
  const showReplyDisclosure = () =>
    (!isBackground() || props.card.isError) && status() !== 'pending' && result().length > 0
  const isTruncated = () => result().length > RESULT_PREVIEW_CHARS
  const resultPreview = () =>
    !expandedFull() && isTruncated() ? `${result().slice(0, RESULT_PREVIEW_CHARS)}…` : result()

  createTrackedEffect(() => {
    if (!showReplyDisclosure()) return
    const el = replyBodyEl()
    void resultPreview()
    if (!el) return
    return attachBottomScrollFade(el)
  })

  const verb = createMemo(() => verbForTool(props.card.toolName, status() === 'pending'))

  return (
    <div
      class={`tool-row subagent-tool-row${status() === 'failed' || status() === 'aborted' ? ' is-error' : ''}`}
      data-component="subagent-tool"
      data-status={status()}
    >
      <div class="subagent-launch-line">
        <button
          type="button"
          class={`subagent-launch-btn${canOpen() ? ' is-clickable' : ''}`}
          disabled={!canOpen()}
          title={
            canOpen()
              ? shortTask()
                ? `Inspect ${primaryLabel()} — ${shortTask()}`
                : `Inspect ${primaryLabel()}`
              : (shortTask() ?? primaryLabel())
          }
          onClick={openInspector}
        >
          <span class="subagent-launch-verb">{verb()}</span>
          <Show
            when={status() === 'pending'}
            fallback={
              <Show
                when={status() === 'completed'}
                fallback={
                  <CircleAlert size={13} class="subagent-launch-icon is-error" aria-hidden="true" />
                }
              >
                <CheckCircle2 size={13} class="subagent-launch-icon is-done" aria-hidden="true" />
              </Show>
            }
          >
            <Loader2 size={13} class="subagent-launch-icon is-running" aria-hidden="true" />
          </Show>
          <span class="subagent-launch-name">{primaryLabel()}</span>
          <Show when={modelLabel()}>
            {(badge) => (
              <span class="subagent-model-pill" title={readString(props.card.details, 'model')}>
                {badge()}
              </span>
            )}
          </Show>
          <Show when={isBackground()}>
            <span class="rp-overview-bg-pill">bg</span>
          </Show>
        </button>

        <Show when={canStop()}>
          <button
            type="button"
            class="subagent-launch-stop"
            aria-label={`Stop ${name() ? capitalizeSubagentName(name() ?? '') : 'Subagent'}`}
            onClick={(event) => void stopSubagent(event)}
          >
            <Square size={10} />
            <span>Stop</span>
          </button>
        </Show>
      </div>

      <Show when={notice()}>
        <div class="task-tool-notice">{notice()}</div>
      </Show>

      <Show when={showReplyDisclosure()}>
        <details
          class="subagent-reply-disclosure"
          onToggle={() => updateBottomScrollFade(replyBodyEl())}
        >
          <summary class="subagent-reply-summary">
            <span>{replyHeading()}</span>
            <ChevronRight size={13} class="subagent-reply-chevron" aria-hidden="true" />
          </summary>
          <div ref={setReplyBodyEl} class="subagent-reply-body">
            <MarkdownContent text={resultPreview()} />
            <Show when={isTruncated()}>
              <button
                type="button"
                class="task-tool-open"
                onClick={() => setExpandedFull((v) => !v)}
              >
                {expandedFull() ? 'Show less' : `Show full message (${result().length} chars)`}
              </button>
            </Show>
          </div>
        </details>
      </Show>
    </div>
  )
}
