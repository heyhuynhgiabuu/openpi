import { ArrowUp, Bot, Square } from '@/lib/icons'
import { createSignal, onCleanup, Show } from 'solid-js'
import type { OpenPiSubagentNode, SendSubagentMessageResult } from '../../lib/ipc'
import { capitalizeSubagentName, formatSubagentModelBadge } from '../../lib/subagentDisplay'

export interface SubagentComposerProps {
  childConversationId: number
  label: string
  preset?: string | null
  node?: OpenPiSubagentNode
  canMessage: boolean
  isWorking: boolean
  canStop?: boolean
  stopping?: boolean
  disabledReason?: string
  onStop?: () => void
  onSendMessage?: (
    childConversationId: number,
    message: string,
    mode: 'steer' | 'followUp'
  ) => Promise<SendSubagentMessageResult>
}

/**
 * Antigravity-style bottom composer for `SubagentInspectorTab`: active for running/idle
 * persistent background subagents (submits without parent wakeups), and shows a quiet
 * status line for foreground or stopped subagents.
 */
export function SubagentComposer(props: SubagentComposerProps) {
  const [draft, setDraft] = createSignal('')
  const [sending, setSending] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  let disposed = false
  onCleanup(() => {
    disposed = true
  })

  const chipLabel = () => capitalizeSubagentName(props.preset ?? props.node?.preset ?? props.label)
  const modelBadge = () => formatSubagentModelBadge(props.node?.model, props.node?.thinkingLevel)
  const fallbackTitle = () =>
    props.node?.failoverTrail?.length
      ? `Fallback after: ${props.node.failoverTrail.map((f) => `${f.model} (${f.reason})`).join('; ')}`
      : props.node?.model

  const submit = async () => {
    const text = draft().trim()
    if (!text || sending() || !props.canMessage || !props.onSendMessage) return
    const mode: 'steer' | 'followUp' = props.isWorking ? 'steer' : 'followUp'
    setSending(true)
    setError(null)
    try {
      const res = await props.onSendMessage(props.childConversationId, text, mode)
      if (disposed) return
      if (res.sent) {
        setDraft('')
      } else {
        setError(res.error ?? 'Message could not be delivered.')
      }
    } catch (err) {
      if (disposed) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!disposed) setSending(false)
    }
  }

  return (
    <div class="subagent-composer-wrap">
      <Show
        when={props.canMessage && props.onSendMessage}
        fallback={
          <div class="subagent-composer-readonly">
            <Bot size={13} aria-hidden="true" />
            <span>{chipLabel()}</span>
            <Show when={modelBadge()}>
              {(badge) => (
                <span
                  class={`subagent-model-pill${props.node?.failoverTrail?.length ? ' is-fallback' : ''}`}
                  title={fallbackTitle()}
                >
                  {badge()}
                </span>
              )}
            </Show>
            <span class="subagent-composer-sep">·</span>
            <span>{props.disabledReason ?? 'Foreground subagent'}</span>
            <Show when={props.canStop && props.onStop}>
              <button
                type="button"
                class="subagent-composer-stop subagent-composer-stop--end"
                disabled={props.stopping}
                onClick={() => props.onStop?.()}
              >
                <Square size={10} aria-hidden="true" />
                <span>{props.stopping ? 'Stopping…' : 'Stop'}</span>
              </button>
            </Show>
          </div>
        }
      >
        <Show when={error()}>{(msg) => <div class="subagent-composer-error">{msg()}</div>}</Show>
        <div class="subagent-composer-card">
          <textarea
            class="subagent-composer-input"
            rows={2}
            placeholder={`Message ${props.label}…`}
            aria-label={`Message ${props.label}`}
            value={draft()}
            disabled={sending()}
            onInput={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                event.preventDefault()
                void submit()
              }
            }}
          />
          <div class="subagent-composer-bar">
            <span class="subagent-composer-chip">
              <Bot size={13} aria-hidden="true" />
              <span>{chipLabel()}</span>
              <Show when={modelBadge()}>
                {(badge) => (
                  <span
                    class={`subagent-model-pill${props.node?.failoverTrail?.length ? ' is-fallback' : ''}`}
                    title={fallbackTitle()}
                  >
                    {badge()}
                  </span>
                )}
              </Show>
              <Show when={props.isWorking}>
                <span class="subagent-composer-mode">steer</span>
              </Show>
            </span>
            <div class="subagent-composer-actions">
              <Show when={props.canStop && props.onStop}>
                <button
                  type="button"
                  class="subagent-composer-stop"
                  disabled={props.stopping}
                  onClick={() => props.onStop?.()}
                >
                  <Square size={10} aria-hidden="true" />
                  <span>{props.stopping ? 'Stopping…' : 'Stop'}</span>
                </button>
              </Show>
              <button
                type="button"
                class="subagent-composer-send"
                disabled={sending() || draft().trim().length === 0}
                aria-label="Send message to subagent"
                title={props.isWorking ? 'Steer subagent (Enter)' : 'Send message (Enter)'}
                onClick={() => void submit()}
              >
                <ArrowUp size={13} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </Show>
    </div>
  )
}
