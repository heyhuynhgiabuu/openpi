/**
 * pwa/RemoteComposer — Phase 9.4 mobile prompt, steer, follow-up, and abort controls.
 *
 * Shown in the Live tab when desktop Settings → General → Remote enables remote control.
 * Every action goes through the same bearer + Origin + Zod boundary as gate approvals.
 */
import { Show, createSignal, createTrackedEffect } from 'solid-js'
import { ApiError, api } from './api'

type ComposerMode = 'prompt' | 'steer' | 'follow-up'

interface RemoteComposerProps {
  controlEnabled: boolean
  hasActiveSession: boolean
  multiSession?: boolean
  selectedConversationId?: number | null
  disabled?: boolean
  onUnauthenticated: () => void
}

const MODE_LABELS: ReadonlyArray<{ id: ComposerMode; label: string }> = [
  { id: 'prompt', label: 'Prompt' },
  { id: 'steer', label: 'Steer' },
  { id: 'follow-up', label: 'Follow-up' },
]

export function RemoteComposer(props: RemoteComposerProps) {
  const [mode, setMode] = createSignal<ComposerMode>('prompt')
  const [text, setText] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [feedback, setFeedback] = createSignal<{ kind: 'ok' | 'err'; text: string } | null>(null)
  let requestSeq = 0

  const activeConvId = (): number | null =>
    props.multiSession ? (props.selectedConversationId ?? null) : null

  const isStale = (seq: number, targetConvId: number | null): boolean =>
    seq !== requestSeq || activeConvId() !== targetConvId

  createTrackedEffect(() => {
    void props.selectedConversationId
    requestSeq += 1
    setBusy(false)
    setFeedback(null)
  })

  const canSend = (): boolean =>
    !props.disabled &&
    (props.multiSession ? props.selectedConversationId != null : props.hasActiveSession)

  const placeholderText = (): string => {
    if (props.multiSession) {
      return props.selectedConversationId != null
        ? `Send ${mode()} to session #${props.selectedConversationId}…`
        : 'Select or create a session to enable sending…'
    }
    return props.hasActiveSession
      ? `Send ${mode()} to active desktop session…`
      : 'Open a session on desktop to enable sending…'
  }

  const handleError = (err: unknown): void => {
    if (err instanceof ApiError && err.status === 401) {
      props.onUnauthenticated()
      return
    }
    if (err instanceof ApiError && err.code === 'remote_control_disabled') {
      setFeedback({
        kind: 'err',
        text: props.multiSession
          ? 'Remote control is disabled. Restart with --control-enabled.'
          : 'Remote control was disabled on the desktop.',
      })
      return
    }
    if (err instanceof ApiError && err.code === 'not_found') {
      setFeedback({ kind: 'err', text: 'This session is no longer available.' })
      return
    }
    if (err instanceof ApiError && err.code === 'no_active_session') {
      setFeedback({ kind: 'err', text: 'No active session on desktop.' })
      return
    }
    if (err instanceof ApiError && err.code === 'sidecar_unavailable') {
      setFeedback({ kind: 'err', text: 'Agent sidecar is unavailable on desktop.' })
      return
    }
    setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Request failed' })
  }

  const submit = async (event: Event): Promise<void> => {
    event.preventDefault()
    const trimmed = text().trim()
    if (!trimmed || busy() || !canSend()) return
    const currentMode = mode()
    const convId = activeConvId()
    const seq = ++requestSeq
    setBusy(true)
    setFeedback(null)
    try {
      if (convId !== null) {
        if (currentMode === 'prompt') await api.sendConversationPrompt(convId, trimmed)
        else if (currentMode === 'steer') await api.sendConversationSteer(convId, trimmed)
        else await api.sendConversationFollowUp(convId, trimmed)
      } else {
        if (currentMode === 'prompt') await api.sendPrompt(trimmed)
        else if (currentMode === 'steer') await api.sendSteer(trimmed)
        else await api.sendFollowUp(trimmed)
      }
      if (isStale(seq, convId)) return
      setText('')
      setFeedback({ kind: 'ok', text: `Sent ${currentMode}.` })
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        props.onUnauthenticated()
        return
      }
      if (isStale(seq, convId)) return
      handleError(err)
    } finally {
      if (!isStale(seq, convId)) setBusy(false)
    }
  }

  const abort = async (): Promise<void> => {
    if (busy() || !canSend()) return
    const convId = activeConvId()
    const seq = ++requestSeq
    setBusy(true)
    setFeedback(null)
    try {
      if (convId !== null) await api.abortConversation(convId)
      else await api.abortSession()
      if (isStale(seq, convId)) return
      setFeedback({ kind: 'ok', text: 'Abort sent.' })
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        props.onUnauthenticated()
        return
      }
      if (isStale(seq, convId)) return
      handleError(err)
    } finally {
      if (!isStale(seq, convId)) setBusy(false)
    }
  }

  return (
    <Show
      when={props.controlEnabled}
      fallback={
        <p class="muted">
          {props.multiSession
            ? 'Remote control is off — start openpi-daemon with --control-enabled to send prompts, create sessions, or abort.'
            : 'Remote control is off — enable in Desktop Settings → General → Remote to send prompts or abort.'}
        </p>
      }
    >
      <form class="card composer" onSubmit={(e) => void submit(e)}>
        <div class="composer-modes">
          {MODE_LABELS.map((item) => (
            <button
              type="button"
              class={mode() === item.id ? 'active' : 'secondary'}
              disabled={busy()}
              onClick={() => setMode(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <textarea
          rows={3}
          placeholder={placeholderText()}
          value={text()}
          disabled={busy() || !canSend()}
          onInput={(e) => setText(e.currentTarget.value)}
        />
        <div class="row composer-actions">
          <button type="submit" disabled={busy() || !canSend() || text().trim().length === 0}>
            Send
          </button>
          <button
            type="button"
            class="danger"
            disabled={busy() || !canSend()}
            onClick={() => void abort()}
          >
            Stop
          </button>
        </div>
        <Show when={feedback()}>
          {(item) => <p class={item().kind === 'err' ? 'error' : 'muted'}>{item().text}</p>}
        </Show>
      </form>
    </Show>
  )
}
