/**
 * pwa/GateCards — pending approvals, the P0's only mutation surface.
 *
 * Cards arrive on the gate_update stream; decisions POST the card's one-time
 * token. 409/410 answers simply drop the card: someone else answered, or the
 * gate is gone.
 */
import { For, Show, createMemo, createSignal } from 'solid-js'
import {
  remoteAskQuestionPayloadSchema,
  type AskQuestionAnswerItem,
} from '../src/lib/askQuestionTypes'
import { preapplyReviewSchema } from '../src/lib/extensionUiTypes'
import { api, ApiError, type RemoteGate } from './api'
import { AskQuestionGateCard } from './AskQuestionGateCard'

interface GateState {
  pending: RemoteGate[]
  notice: string
}

export function GateCards(props: {
  state: GateState
  controlEnabled?: boolean
  onUnauthenticated: () => void
}) {
  const [busyId, setBusyId] = createSignal('')
  const [error, setError] = createSignal('')

  const handleDecisionError = (err: unknown, fallback: string): void => {
    // 409/410: answered elsewhere or expired — the next gate_update drops
    // the card. 401: pairing is dead; reset to the pair screen.
    if (err instanceof ApiError && (err.status === 409 || err.status === 410)) {
      setError('')
    } else if (err instanceof ApiError && err.status === 401) {
      props.onUnauthenticated()
    } else if (err instanceof ApiError && err.status === 403) {
      setError('Custom "Other" text requires Remote control to be enabled on desktop.')
    } else if (err instanceof ApiError && err.status === 413) {
      setError('Answer is too large (64 KB limit). Shorten your "Other" text and try again.')
    } else {
      setError(fallback)
    }
  }

  const decide = async (gate: RemoteGate, approve: boolean): Promise<void> => {
    const review = preapplyReviewSchema.safeParse(gate.payload)
    // A supplied payload must be reviewable before it can be approved.
    if (approve && gate.payload !== undefined && !review.success) return
    if (
      approve &&
      gate.kind === 'input' &&
      remoteAskQuestionPayloadSchema.safeParse(gate.payload).success
    ) {
      return
    }
    setBusyId(gate.id)
    setError('')
    try {
      // Hunk gates approve as a whole from the phone: all indexes or none.
      const approvedIndexes =
        approve && review.success ? review.data.hunks.map((_, index) => index) : undefined
      await api.decideGate(gate.id, approve, gate.gateToken, approvedIndexes)
    } catch (err) {
      handleDecisionError(err, 'Decision failed. Check your connection and try again.')
    } finally {
      setBusyId('')
    }
  }

  const submitAsk = async (gate: RemoteGate, answers: AskQuestionAnswerItem[]): Promise<void> => {
    setBusyId(gate.id)
    setError('')
    try {
      await api.decideGate(gate.id, true, gate.gateToken, undefined, answers)
    } catch (err) {
      handleDecisionError(err, 'Submission failed. Check your connection and try again.')
    } finally {
      setBusyId('')
    }
  }

  return (
    <Show when={props.state.pending.length > 0 || props.state.notice || error()}>
      <h2>Pending approvals</h2>
      <Show when={error()}>
        <p class="error">{error()}</p>
      </Show>
      <Show when={props.state.notice}>
        <p class="muted">{props.state.notice}</p>
      </Show>
      <For each={props.state.pending} keyed={(gate) => gate.id}>
        {(gate) => {
          const askParsed = createMemo(() =>
            gate().kind === 'input'
              ? remoteAskQuestionPayloadSchema.safeParse(gate().payload)
              : null
          )
          const askPayload = createMemo(() => {
            const res = askParsed()
            return res?.success ? res.data : undefined
          })
          const parsed = createMemo(() => preapplyReviewSchema.safeParse(gate().payload))
          const review = createMemo(() => {
            const res = parsed()
            return res.success ? res.data : undefined
          })
          const invalid = createMemo(
            () => gate().payload !== undefined && !parsed().success && !askParsed()?.success
          )
          const attrParts = createMemo(() => {
            const attr = gate().attribution
            return attr
              ? [
                  attr.workspaceName,
                  attr.sessionTitle,
                  attr.subagentName ? `Subagent: ${attr.subagentName}` : undefined,
                ].filter((v): v is string => Boolean(v))
              : []
          })
          return (
            <div class="card gate">
              <Show when={attrParts().length > 0}>
                <p class="muted gate-attribution">{attrParts().join(' · ')}</p>
              </Show>
              <strong>{gate().title}</strong>
              <Show when={!askPayload() || (askPayload()?.questions.length ?? 0) > 1}>
                <p class="muted">{gate().summary}</p>
              </Show>
              <Show
                when={askPayload()}
                fallback={
                  <>
                    <Show when={review()}>
                      {(value) => (
                        <section class="gate-review" aria-label="Changes to approve">
                          <p class="review-path">{value().path}</p>
                          <For each={value().hunks}>
                            {(hunk, index) => (
                              <div>
                                <p class="muted">
                                  Hunk {index() + 1} · −{hunk.removed} / +{hunk.added}
                                </p>
                                <pre aria-label={`Hunk ${index() + 1} diff`}>{hunk.diff}</pre>
                              </div>
                            )}
                          </For>
                          <p class="muted">
                            Approval includes every hunk shown. For selective review, use the
                            desktop.
                          </p>
                        </section>
                      )}
                    </Show>
                    <Show when={invalid()}>
                      <p class="error">Review unavailable. Deny or review on the desktop.</p>
                    </Show>
                    <button
                      onClick={() => void decide(gate(), true)}
                      disabled={invalid() || busyId() === gate().id}
                    >
                      {review() ? `Approve all ${review()?.hunks.length ?? 0} hunks` : 'Approve'}
                    </button>
                    <button
                      class="danger"
                      onClick={() => void decide(gate(), false)}
                      disabled={busyId() === gate().id}
                    >
                      Deny
                    </button>
                  </>
                }
              >
                {(ask) => (
                  <AskQuestionGateCard
                    gate={gate()}
                    payload={ask()}
                    controlEnabled={Boolean(props.controlEnabled)}
                    busy={busyId() === gate().id}
                    onSubmit={(answers) => submitAsk(gate(), answers)}
                    onDismiss={() => decide(gate(), false)}
                  />
                )}
              </Show>
            </div>
          )
        }}
      </For>
    </Show>
  )
}
