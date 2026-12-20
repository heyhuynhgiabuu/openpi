/**
 * pwa/AskQuestionGateCard — structured `ask_question` UI for the Mobile PWA.
 *
 * Renders questions and options strictly as plain text, stores exact raw option
 * strings (preserving `(Recommended) ` prefixes to match desktop validation),
 * and disables custom free-text `Other` input when `controlEnabled` is false.
 */
import { For, Show, createMemo, createSignal } from 'solid-js'
import {
  ASK_QUESTION_MAX_OTHER_CHARS,
  createEmptyAskDraft,
  hasAskDraftAnswer,
  parseAskOptionLabel,
  toAskAnswerItem,
  type AskDraftAnswer,
  type AskQuestionAnswerItem,
  type RemoteAskQuestionPayload,
} from '../src/lib/askQuestionTypes'
import type { RemoteGate } from './api'

export interface AskQuestionGateCardProps {
  gate: RemoteGate
  payload: RemoteAskQuestionPayload
  controlEnabled: boolean
  busy: boolean
  onSubmit: (answers: AskQuestionAnswerItem[]) => Promise<void>
  onDismiss: () => Promise<void>
}

export function AskQuestionGateCard(props: AskQuestionGateCardProps) {
  const [drafts, setDrafts] = createSignal<AskDraftAnswer[]>([])

  const draftAt = (index: number): AskDraftAnswer => drafts()[index] ?? createEmptyAskDraft()

  const updateDraft = (index: number, fn: (current: AskDraftAnswer) => AskDraftAnswer): void => {
    setDrafts((prev) =>
      props.payload.questions.map((_, idx) =>
        idx === index
          ? fn(prev[idx] ?? createEmptyAskDraft())
          : (prev[idx] ?? createEmptyAskDraft())
      )
    )
  }

  const effectiveDraft = (index: number): AskDraftAnswer => {
    const draft = draftAt(index)
    if (props.controlEnabled || !draft.other) return draft
    return { ...draft, other: '' }
  }

  const toggleOption = (qIndex: number, rawOption: string, isMulti: boolean): void => {
    updateDraft(qIndex, (current) => {
      const selected = isMulti
        ? current.selected.includes(rawOption)
          ? current.selected.filter((entry) => entry !== rawOption)
          : [...current.selected, rawOption]
        : [rawOption]
      return {
        selected,
        other: isMulti ? current.other : '',
        skipped: false,
      }
    })
  }

  const setOther = (qIndex: number, value: string, isMulti: boolean): void => {
    const other = value.slice(0, ASK_QUESTION_MAX_OTHER_CHARS)
    updateDraft(qIndex, (current) => ({
      selected: !isMulti && other.trim().length > 0 ? [] : current.selected,
      other,
      skipped: false,
    }))
  }

  const toggleSkip = (qIndex: number): void => {
    updateDraft(qIndex, (current) =>
      current.skipped ? createEmptyAskDraft() : { selected: [], other: '', skipped: true }
    )
  }

  const canSubmit = createMemo(() =>
    props.payload.questions.some((_, idx) => {
      const draft = effectiveDraft(idx)
      return draft.skipped || hasAskDraftAnswer(draft)
    })
  )

  const handleSubmit = (): void => {
    if (props.busy || !canSubmit()) return
    const answers = props.payload.questions.map((_, idx) =>
      toAskAnswerItem(idx, effectiveDraft(idx))
    )
    void props.onSubmit(answers)
  }

  return (
    <section class="ask-gate" aria-label="Questions to answer">
      <For each={props.payload.questions} keyed={false}>
        {(question, qIndex) => {
          const isMulti = () => Boolean(question().isMultiSelect)
          const draft = () => draftAt(qIndex)
          return (
            <div class="ask-gate-question">
              <Show
                when={
                  props.payload.questions.length > 1 || question().question !== props.gate.title
                }
              >
                <p class="ask-gate-qtext">
                  {props.payload.questions.length > 1 ? `Q${qIndex + 1}. ` : ''}
                  {question().question}
                </p>
              </Show>
              <div class="ask-gate-options">
                <For each={question().options}>
                  {(rawOption) => {
                    const label = parseAskOptionLabel(rawOption)
                    const checked = () => draft().selected.includes(rawOption)
                    return (
                      <label class={`ask-gate-option${checked() ? ' is-selected' : ''}`}>
                        <input
                          type={isMulti() ? 'checkbox' : 'radio'}
                          name={`ask-${props.gate.id}-${qIndex}`}
                          checked={checked()}
                          disabled={props.busy}
                          onChange={() => toggleOption(qIndex, rawOption, isMulti())}
                        />
                        <span class="ask-gate-option-text">{label.text}</span>
                        <Show when={label.recommended}>
                          <span class="badge ask-gate-rec">Recommended</span>
                        </Show>
                      </label>
                    )
                  }}
                </For>
              </div>
              <div class="ask-gate-other-wrap">
                <input
                  type="text"
                  class="ask-gate-other"
                  placeholder={props.controlEnabled ? 'Other (optional)…' : 'Other (disabled)'}
                  aria-label={`Other answer for question ${qIndex + 1}`}
                  maxlength={ASK_QUESTION_MAX_OTHER_CHARS}
                  value={props.controlEnabled ? draft().other : ''}
                  disabled={props.busy || !props.controlEnabled}
                  onInput={(event) => setOther(qIndex, event.currentTarget.value, isMulti())}
                />
              </div>
              <div class="ask-gate-meta">
                <button
                  type="button"
                  class={`secondary ask-gate-skip${draft().skipped ? ' is-active' : ''}`}
                  disabled={props.busy}
                  onClick={() => toggleSkip(qIndex)}
                >
                  {draft().skipped ? 'Skipped' : 'Skip'}
                </button>
              </div>
            </div>
          )
        }}
      </For>
      <Show when={!props.controlEnabled}>
        <p class="muted ask-gate-hint">Enable Remote control on desktop to send custom text.</p>
      </Show>
      <div class="ask-gate-actions">
        <button type="button" onClick={handleSubmit} disabled={props.busy || !canSubmit()}>
          Submit answers
        </button>
        <button
          type="button"
          class="danger"
          onClick={() => void props.onDismiss()}
          disabled={props.busy}
        >
          Dismiss
        </button>
      </div>
    </section>
  )
}
