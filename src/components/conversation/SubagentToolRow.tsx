import { type Component, createMemo, createSignal, Show } from 'solid-js'
import type { ToolCard } from '../../types/session'
import { SessionProgressDot } from './SessionProgressDot'

const RESULT_PREVIEW_CHARS = 4000

export interface SubagentToolRowProps {
  card: ToolCard
  onOpenSubSession?: (sessionRef: string | null) => void
  onCancelTask?: (taskRef: string) => Promise<void>
}

function readString(obj: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = obj?.[key]
  return typeof value === 'string' && value.trim() ? value : undefined
}

function readConvId(obj: Record<string, unknown> | undefined): number | null {
  const value = obj?.conversationId
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

export const SubagentToolRow: Component<SubagentToolRowProps> = (props) => {
  const [open, setOpen] = createSignal(false)
  const [expanded, setExpanded] = createSignal(false)
  const [notice, setNotice] = createSignal<string | null>(null)

  const convId = createMemo(() => readConvId(props.card.details))
  const name = createMemo(
    () => readString(props.card.details, 'name') ?? readString(props.card.args, 'name')
  )
  const preset = createMemo(
    () => readString(props.card.details, 'preset') ?? readString(props.card.args, 'preset')
  )
  const detailStatus = createMemo(() => readString(props.card.details, 'status'))
  const isBackground = () => props.card.toolName === 'subagent_spawn'

  const status = createMemo<'pending' | 'completed' | 'failed'>(() => {
    if (props.card.isError) return 'failed'
    if (props.card.streaming || detailStatus() === 'starting') return 'pending'
    return 'completed'
  })

  const title = createMemo(() => {
    const base = props.card.toolName.replace('subagent_', 'subagent ')
    const label = name() ?? preset()
    const task = readString(props.card.args, 'task') ?? readString(props.card.args, 'message')
    const shortTask = task && task.length > 60 ? `${task.slice(0, 59)}…` : task
    return [base, label, shortTask].filter(Boolean).join(' · ')
  })

  const canOpen = () => Boolean(convId() !== null && props.onOpenSubSession)
  const canStop = () =>
    Boolean(
      isBackground() && props.onCancelTask && (name() || convId() !== null) && !props.card.isError
    )

  const stopSubagent = async () => {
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
    if (!window.confirm(`Stop background subagent "${targetName ?? `#${id}`}"?`)) return
    setNotice('Stopping…')
    try {
      await props.onCancelTask(ref)
      setNotice('Stopped.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const result = () => props.card.output?.trim() ?? ''
  const isTruncated = () => result().length > RESULT_PREVIEW_CHARS
  const resultPreview = () =>
    !expanded() && isTruncated() ? `${result().slice(0, RESULT_PREVIEW_CHARS)}…` : result()

  const progressStatus = createMemo(() => (isBackground() ? 'background' : 'running'))

  return (
    <div
      class={`tool-row task-tool${props.card.isError ? ' is-error' : ''}`}
      data-component="subagent-tool"
      data-status={status()}
    >
      <button
        type="button"
        class="tool-ran-header"
        aria-expanded={open() ? 'true' : 'false'}
        onClick={() => setOpen((v) => !v)}
      >
        <Show when={status() === 'pending'}>
          <SessionProgressDot status={progressStatus()} />
        </Show>
        <span class="tool-row-title">{title()}</span>
        <Show when={isBackground()}>
          <span class="tool-row-meta">background</span>
        </Show>
        <Show when={convId() !== null}>
          <span class="tool-row-meta">conv #{convId()}</span>
        </Show>
        <span class="tool-row-status" data-status={status()}>
          {props.card.isError
            ? 'failed'
            : (detailStatus() ?? (status() === 'pending' ? 'running' : status()))}
        </span>
        <span class="tool-chevron" data-open={open()} aria-hidden="true">
          {open() ? '⌄' : '›'}
        </span>
      </button>

      <Show when={open()}>
        <div class="tool-output-connector">
          <div class="task-tool-panel">
            <Show when={canOpen() || canStop()}>
              <div class="task-tool-actions">
                <Show when={canOpen()}>
                  <button
                    type="button"
                    class="task-tool-open"
                    onClick={() => {
                      const id = convId()
                      if (id !== null) props.onOpenSubSession?.(`durable://${id}`)
                    }}
                  >
                    Open sub-session ›
                  </button>
                </Show>
                <Show when={canStop()}>
                  <button
                    type="button"
                    class="task-tool-cancel"
                    onClick={() => void stopSubagent()}
                  >
                    Stop subagent
                  </button>
                </Show>
              </div>
            </Show>
            <Show when={notice()}>
              <span class="task-tool-notice">{notice()}</span>
            </Show>
            <Show when={result()}>
              <div class={`tool-ran-output${props.card.isError ? ' is-error' : ''}`}>
                <pre>{resultPreview()}</pre>
                <Show when={isTruncated()}>
                  <button
                    type="button"
                    class="task-tool-open"
                    onClick={() => setExpanded((v) => !v)}
                  >
                    {expanded() ? 'Show less' : `Show full output (${result().length} chars)`}
                  </button>
                </Show>
              </div>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  )
}
