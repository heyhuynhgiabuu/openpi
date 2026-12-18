import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CornerDownLeft,
  MessageCircleQuestion,
  X,
} from '@/lib/icons'
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js'
import {
  ASK_QUESTION_MAX_OTHER_CHARS,
  createEmptyAskDraft,
  encodeAskQuestionResponse,
  hasAskDraftAnswer,
  parseAskOptionLabel,
  toAskAnswerItem,
  type AskDraftAnswer,
} from '../../lib/askQuestionTypes'
import {
  type AskQuestionExtensionUiRequest,
  dockedAskQuestionForConversation,
  useExtensionUiStore,
} from '../../lib/extensionUiStore'

interface AskQuestionCardProps {
  request: AskQuestionExtensionUiRequest
  onSubmit: (encodedValue: string) => void
  onDismiss: () => void
}

function AskQuestionCard(props: AskQuestionCardProps) {
  const [step, setStep] = createSignal(0)
  const [collapsed, setCollapsed] = createSignal(false)
  const [drafts, setDrafts] = createSignal<AskDraftAnswer[]>(
    props.request.questions.map(() => createEmptyAskDraft())
  )
  let otherInputRef: HTMLInputElement | undefined
  let sectionEl: HTMLElement | undefined
  onCleanup(() => sectionEl?.removeEventListener('keydown', handleCardKeyDown))
  const attachKeyDown = (el: HTMLElement) => {
    sectionEl?.removeEventListener('keydown', handleCardKeyDown)
    sectionEl = el
    el.addEventListener('keydown', handleCardKeyDown)
  }

  const total = () => props.request.questions.length
  const currentQuestion = createMemo(
    () => props.request.questions[step()] ?? props.request.questions[0]
  )
  const currentDraft = createMemo(() => drafts()[step()] ?? createEmptyAskDraft())
  const isLastStep = () => step() >= total() - 1
  const canAdvance = () => hasAskDraftAnswer(currentDraft())

  const updateCurrentDraft = (updater: (prev: AskDraftAnswer) => AskDraftAnswer) => {
    const idx = step()
    setDrafts((prev) => prev.map((entry, i) => (i === idx ? updater(entry) : entry)))
  }

  const submitAll = (finalDrafts: readonly AskDraftAnswer[]) => {
    const answers = finalDrafts.map((draft, idx) => toAskAnswerItem(idx, draft))
    props.onSubmit(encodeAskQuestionResponse({ answers }))
  }

  const toggleOption = (option: string) => {
    const multi = currentQuestion().isMultiSelect === true
    updateCurrentDraft((prev) => {
      if (multi) {
        const exists = prev.selected.includes(option)
        const selected = exists
          ? prev.selected.filter((item) => item !== option)
          : [...prev.selected, option]
        return { ...prev, selected, skipped: false }
      }
      return { selected: [option], other: '', skipped: false }
    })
  }

  const setOtherText = (text: string) => {
    const clamped = text.slice(0, ASK_QUESTION_MAX_OTHER_CHARS)
    const multi = currentQuestion().isMultiSelect === true
    updateCurrentDraft((prev) => ({
      selected: multi ? prev.selected : clamped.trim().length > 0 ? [] : prev.selected,
      other: clamped,
      skipped: false,
    }))
  }

  const handleSkip = () => {
    const idx = step()
    const nextDrafts = drafts().map((entry, i) =>
      i === idx ? { selected: [], other: '', skipped: true } : entry
    )
    setDrafts(nextDrafts)
    if (isLastStep()) submitAll(nextDrafts)
    else setStep(idx + 1)
  }

  const handlePrimary = () => {
    if (!canAdvance()) return
    if (isLastStep()) submitAll(drafts())
    else setStep((s) => Math.min(total() - 1, s + 1))
  }

  const handleCardKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      // Prevent global `interruptAgent` (`Escape`) from aborting the active run while interacting here.
      event.preventDefault()
      event.stopPropagation()
      if (document.activeElement === otherInputRef) otherInputRef?.blur()
      else setCollapsed((prev) => !prev)
      return
    }
    const target = event.target
    const inInput = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
    if (inInput) return
    if (
      !collapsed() &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      /^[1-9]$/.test(event.key)
    ) {
      const idx = Number(event.key) - 1
      const options = currentQuestion().options
      if (idx < options.length) {
        event.preventDefault()
        event.stopPropagation()
        toggleOption(options[idx])
      } else if (idx === options.length) {
        event.preventDefault()
        event.stopPropagation()
        otherInputRef?.focus()
      }
    }
  }

  return (
    <section
      ref={attachKeyDown}
      class={`ask-dock-wrap${collapsed() ? ' is-collapsed' : ''}`}
      aria-label="Agent question"
      tabindex={-1}
    >
      <div class="ask-dock-card">
        <div class="ask-dock-header">
          <MessageCircleQuestion size={14} class="ask-dock-icon" aria-hidden="true" />
          <span class="ask-dock-question">{currentQuestion().question}</span>
          <Show when={currentQuestion().isMultiSelect}>
            <span class="ask-dock-pill">Multiple</span>
          </Show>
          <Show when={total() > 1}>
            <div class="ask-dock-stepper" aria-label="Question navigation">
              <button
                type="button"
                class="ask-dock-icon-btn"
                aria-label="Previous question"
                disabled={step() === 0}
                onClick={() => setStep((s) => Math.max(0, s - 1))}
              >
                <ChevronLeft size={13} aria-hidden="true" />
              </button>
              <span class="ask-dock-step-count">
                {step() + 1}/{total()}
              </span>
              <button
                type="button"
                class="ask-dock-icon-btn"
                aria-label="Next question"
                disabled={isLastStep()}
                onClick={() => setStep((s) => Math.min(total() - 1, s + 1))}
              >
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            </div>
          </Show>
          <button
            type="button"
            class="ask-dock-icon-btn"
            aria-label={collapsed() ? 'Expand question' : 'Collapse question'}
            aria-expanded={collapsed() ? 'false' : 'true'}
            onClick={() => setCollapsed((prev) => !prev)}
          >
            {collapsed() ? (
              <ChevronUp size={14} aria-hidden="true" />
            ) : (
              <ChevronDown size={14} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            class="ask-dock-icon-btn"
            aria-label="Dismiss question"
            title="Dismiss"
            onClick={props.onDismiss}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        <Show when={!collapsed()}>
          <div class="ask-dock-body">
            <div
              class="ask-dock-options"
              role={currentQuestion().isMultiSelect ? 'group' : 'radiogroup'}
            >
              <For each={currentQuestion().options}>
                {(option, idx) => {
                  const parsed = () => parseAskOptionLabel(option)
                  const selected = () => currentDraft().selected.includes(option)
                  return (
                    <button
                      type="button"
                      class={`ask-dock-option${selected() ? ' is-selected' : ''}`}
                      aria-pressed={selected() ? 'true' : 'false'}
                      onClick={() => toggleOption(option)}
                    >
                      <span class="ask-dock-index">{idx() + 1}</span>
                      <span class="ask-dock-option-label">
                        <Show when={parsed().recommended}>
                          <span class="ask-dock-recommended">Recommended</span>
                        </Show>
                        <span>{parsed().text}</span>
                      </span>
                      <Show when={selected()}>
                        <Check size={13} class="ask-dock-check" aria-hidden="true" />
                      </Show>
                    </button>
                  )
                }}
              </For>
            </div>

            <div class={`ask-dock-other-row${currentDraft().other.trim() ? ' is-selected' : ''}`}>
              <span class="ask-dock-index">{currentQuestion().options.length + 1}</span>
              <input
                ref={otherInputRef}
                type="text"
                class="ask-dock-other-input"
                placeholder="Other (write your answer)"
                aria-label="Other answer"
                maxlength={ASK_QUESTION_MAX_OTHER_CHARS}
                value={currentDraft().other}
                onInput={(event) => setOtherText(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.isComposing) {
                    event.preventDefault()
                    event.stopPropagation()
                    handlePrimary()
                  }
                }}
              />
              <div class="ask-dock-actions">
                <button type="button" class="ask-dock-skip" onClick={handleSkip}>
                  Skip
                </button>
                <button
                  type="button"
                  class="ask-dock-submit"
                  disabled={!canAdvance()}
                  onClick={handlePrimary}
                >
                  <span>{isLastStep() ? 'Submit' : 'Next'}</span>
                  <Show when={isLastStep()}>
                    <CornerDownLeft size={12} aria-hidden="true" />
                  </Show>
                </button>
              </div>
            </div>
          </div>
        </Show>
      </div>
    </section>
  )
}

export interface AskQuestionDockProps {
  activeConversationId: number | null
}

/** Antigravity-style interactive Question Card docked directly above `<Composer>`. */
export function AskQuestionDock(props: AskQuestionDockProps) {
  const uiStore = useExtensionUiStore()
  const activeRequest = createMemo(() =>
    dockedAskQuestionForConversation(uiStore.queue(), props.activeConversationId)
  )

  return (
    <Show when={activeRequest()} keyed>
      {(req) => (
        <AskQuestionCard
          request={req}
          onSubmit={(value) => uiStore.respondById(req.id, { value })}
          onDismiss={() => uiStore.dismissById(req.id)}
        />
      )}
    </Show>
  )
}
