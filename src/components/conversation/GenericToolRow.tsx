import {
  Blocks,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Code2,
  Globe,
  Loader2,
  MessageCircleQuestion,
  Wrench,
} from '@/lib/icons'
import { type Component, createMemo, createSignal, Show } from 'solid-js'
import { labelForTool } from '../../lib/sessionView'
import type { ToolCard } from '../../types/session'
import { extractCommand, MAX_CMD } from './toolCardHelpers'
import { ToolCopyButton } from './ToolCopyButton'
import { cleanErrorBody, extractErrorHint, formatMcpToolName } from './webToolHelpers'

type GenericToolRowProps = {
  card: ToolCard
  shimmerActive?: boolean
}

function renderToolIcon(toolName: string) {
  if (toolName === 'codemode') return <Code2 size={13} class="tool-row-icon" aria-hidden="true" />
  if (toolName.startsWith('browser_'))
    return <Globe size={13} class="tool-row-icon" aria-hidden="true" />
  if (toolName === 'ask_question')
    return <MessageCircleQuestion size={13} class="tool-row-icon" aria-hidden="true" />
  if (formatMcpToolName(toolName))
    return <Blocks size={13} class="tool-row-icon" aria-hidden="true" />
  return <Wrench size={13} class="tool-row-icon" aria-hidden="true" />
}

export const GenericToolRow: Component<GenericToolRowProps> = (props) => {
  const [open, setOpen] = createSignal(false)
  const [showArgs, setShowArgs] = createSignal(false)
  const mcp = createMemo(() => formatMcpToolName(props.card.toolName))
  const preview = createMemo(() => extractCommand(props.card))
  const verb = () => {
    const parsed = mcp()
    if (parsed) return `MCP · ${parsed.server}`
    return labelForTool(props.card.toolName)
  }
  const subject = createMemo(() => {
    const parsed = mcp()
    if (parsed) return parsed.tool
    const raw = preview()
    if (raw === props.card.toolName && labelForTool(props.card.toolName) === 'Tool') return raw
    return raw.length > MAX_CMD ? `${raw.slice(0, MAX_CMD - 1)}…` : raw
  })
  const rawOutput = createMemo(() =>
    props.card.isError ? cleanErrorBody(props.card.output ?? '') : (props.card.output ?? '').trim()
  )
  const argsJson = createMemo(() => {
    const keys = Object.keys(props.card.args)
    if (keys.length === 0) return ''
    try {
      return JSON.stringify(props.card.args, null, 2)
    } catch {
      return ''
    }
  })
  const hasOutput = createMemo(() => rawOutput().length > 0)
  const hasArgs = createMemo(() => argsJson().length > 0)
  const canExpand = createMemo(() => hasOutput() || (!props.card.streaming && hasArgs()))
  const errorHint = createMemo(() =>
    props.card.isError ? extractErrorHint(props.card.output ?? '') : null
  )
  const showingArgs = () => !hasOutput() || showArgs()
  const copyText = () => (showingArgs() && hasArgs() ? argsJson() : rawOutput())
  const copyLabel = createMemo(() =>
    props.card.isError && !(showingArgs() && hasArgs()) ? 'Copy error' : 'Copy'
  )

  return (
    <div class={`tool-row generic-tool-row${props.card.isError ? ' is-error' : ''}`}>
      <button
        type="button"
        class={`tool-ran-header${props.shimmerActive === true ? ' tool-ran-streaming' : ''}`}
        aria-expanded={canExpand() ? (open() ? 'true' : 'false') : undefined}
        title={props.card.toolName}
        style={{ cursor: canExpand() ? 'pointer' : 'default' }}
        onClick={() => canExpand() && setOpen((v) => !v)}
      >
        <Show
          when={props.card.isError && !props.card.streaming}
          fallback={
            <Show when={props.card.streaming} fallback={renderToolIcon(props.card.toolName)}>
              <Loader2 size={13} class="tool-row-icon is-running" aria-hidden="true" />
            </Show>
          }
        >
          <CircleAlert size={13} class="tool-row-icon is-error" aria-hidden="true" />
        </Show>
        <span class="tool-ran-label">{verb()}</span>
        <span class="tool-row-subject">{subject()}</span>
        <Show when={props.card.isError && !props.card.streaming}>
          <span class="tool-failed-pill">Failed</span>
          <Show when={errorHint()}>{(hint) => <span class="tool-error-hint">{hint()}</span>}</Show>
        </Show>
        <Show when={canExpand()}>
          <span class="tool-chevron" data-open={open() ? 'true' : 'false'} aria-hidden="true">
            <Show when={open()} fallback={<ChevronRight size={13} />}>
              <ChevronDown size={13} />
            </Show>
          </span>
        </Show>
      </button>

      <Show when={open() && canExpand()}>
        <div class="tool-output-connector">
          <div class={`tool-detail-card${props.card.isError ? ' is-error' : ''}`}>
            <div class="tool-detail-header">
              <div class="tool-detail-meta">
                <span class="tool-detail-target">{props.card.toolName}</span>
                <Show when={hasOutput() && hasArgs()}>
                  <button
                    type="button"
                    class="tool-detail-toggle-btn"
                    onClick={() => setShowArgs((v) => !v)}
                  >
                    {showArgs() ? 'Output' : 'Input'}
                  </button>
                </Show>
              </div>
              <ToolCopyButton text={copyText()} label={copyLabel()} />
            </div>
            <Show when={showingArgs() && hasArgs()}>
              <pre class="tool-detail-pre">{argsJson()}</pre>
            </Show>
            <Show when={hasOutput() && (!showingArgs() || !hasArgs())}>
              <pre class={`tool-detail-pre${props.card.isError ? ' is-error' : ''}`}>
                {rawOutput()}
              </pre>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  )
}
