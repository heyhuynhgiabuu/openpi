import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  Loader2,
  Terminal,
} from '@/lib/icons'
import {
  type Component,
  createMemo,
  createSignal,
  createTrackedEffect,
  onCleanup,
  Show,
} from 'solid-js'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { ToolCard } from '../../types/session'
import { extractCommand, summarizeShellCommand } from './toolCardHelpers'

type ShellToolRowProps = {
  card: ToolCard
  shimmerActive?: boolean
  displayPreferences: DisplayPreferences
}

export const ShellToolRow: Component<ShellToolRowProps> = (props) => {
  const [open, setOpen] = createSignal(
    Boolean(props.displayPreferences.expandShellToolParts || props.card.isError)
  )
  const [manualToggle, setManualToggle] = createSignal(false)
  const [copyState, setCopyState] = createSignal<'idle' | 'copied' | 'error'>('idle')
  let copyTimer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => {
    if (copyTimer) clearTimeout(copyTimer)
  })

  createTrackedEffect(() => {
    if (!manualToggle()) {
      setOpen(Boolean(props.displayPreferences.expandShellToolParts || props.card.isError))
    }
  })

  const cmd = createMemo(() => extractCommand(props.card))
  const summary = createMemo(() => summarizeShellCommand(cmd()))
  const hasOutput = createMemo(() => Boolean(props.card.output?.trim()))
  const canExpand = createMemo(() => hasOutput() || summary().condensed)
  const actionLabel = createMemo(() => (props.card.streaming ? 'Running' : 'Ran'))

  const scheduleCopyReset = () => {
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => setCopyState('idle'), 1400)
  }

  const handleCopyCommand = () => {
    const text = cmd()
    if (!text) return
    const write = navigator.clipboard?.writeText
    if (!write) {
      setCopyState('error')
      scheduleCopyReset()
      return
    }
    void write
      .call(navigator.clipboard, text)
      .then(() => {
        setCopyState('copied')
        scheduleCopyReset()
      })
      .catch(() => {
        setCopyState('error')
        scheduleCopyReset()
      })
  }

  return (
    <div class={`tool-row shell-tool-row${props.card.isError ? ' is-error' : ''}`}>
      <button
        type="button"
        class={`tool-ran-header${props.shimmerActive === true ? ' tool-ran-streaming' : ''}`}
        onClick={() => {
          if (canExpand()) {
            setManualToggle(true)
            setOpen((v) => !v)
          }
        }}
        style={{ cursor: canExpand() ? 'pointer' : 'default' }}
      >
        <Show
          when={props.card.isError && !props.card.streaming}
          fallback={
            <Show
              when={props.card.streaming}
              fallback={<Terminal size={13} class="tool-row-icon" aria-hidden="true" />}
            >
              <Loader2 size={13} class="tool-row-icon is-running" aria-hidden="true" />
            </Show>
          }
        >
          <CircleAlert size={13} class="tool-row-icon is-error" aria-hidden="true" />
        </Show>
        <span class="tool-ran-label">{actionLabel()}</span>
        <code class="tool-ran-cmd">{summary().summary}</code>
        <Show when={props.card.isError && !props.card.streaming}>
          <span class="tool-failed-pill">Failed</span>
        </Show>
        <Show when={canExpand() && !props.card.streaming}>
          <span class="tool-chevron" data-open={open()} aria-hidden="true">
            <Show when={open()} fallback={<ChevronRight size={13} />}>
              <ChevronDown size={13} />
            </Show>
          </span>
        </Show>
      </button>

      <Show when={open() && canExpand()}>
        <div class="tool-output-connector">
          <div class={`shell-terminal-card${props.card.isError ? ' is-error' : ''}`}>
            <div class="shell-terminal-cmd-row">
              <span class="shell-terminal-prompt" aria-hidden="true">
                $
              </span>
              <code class="shell-terminal-cmd">{cmd()}</code>
              <button
                type="button"
                class={`shell-terminal-copy${copyState() === 'error' ? ' is-error' : ''}`}
                aria-label={copyState() === 'error' ? 'Copy failed' : 'Copy command'}
                title={
                  copyState() === 'copied'
                    ? 'Copied'
                    : copyState() === 'error'
                      ? 'Copy failed'
                      : 'Copy command'
                }
                onClick={handleCopyCommand}
              >
                <Show
                  when={copyState() === 'copied'}
                  fallback={
                    <Show when={copyState() === 'error'} fallback={<Copy size={12} />}>
                      <AlertTriangle size={12} />
                    </Show>
                  }
                >
                  <Check size={12} />
                </Show>
              </button>
            </div>
            <Show when={hasOutput()}>
              <div class={`shell-terminal-output${props.card.isError ? ' is-error' : ''}`}>
                <pre>{props.card.output}</pre>
              </div>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  )
}
