import { Check, RotateCcw } from '@/lib/icons'
import { For, Show } from 'solid-js'
import {
  CONVERSATION_STEPS_OPTIONS,
  type ConversationStepsPreference,
  DEFAULT_APPEARANCE_PREFERENCES,
} from '../../lib/appearancePreferences'

interface AppearanceChatSectionProps {
  value: ConversationStepsPreference
  savedKey: string | null
  highlighted?: boolean
  onSave: (value: ConversationStepsPreference) => void
  onReset: () => void
}

export function AppearanceChatSection(props: AppearanceChatSectionProps) {
  const isDefault = () => props.value === DEFAULT_APPEARANCE_PREFERENCES.conversationSteps
  const moveOption = (dir: number, groupEl: HTMLDivElement) => {
    const idx = CONVERSATION_STEPS_OPTIONS.findIndex((opt) => opt.value === props.value)
    const current = idx >= 0 ? idx : 0
    const nextIdx =
      (current + dir + CONVERSATION_STEPS_OPTIONS.length) % CONVERSATION_STEPS_OPTIONS.length
    const next = CONVERSATION_STEPS_OPTIONS[nextIdx]
    if (!next) return
    props.onSave(next.value)
    groupEl.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIdx]?.focus()
  }

  return (
    <section
      class={`osp-section${props.highlighted ? ' is-search-highlight' : ''}`}
      data-setting-section="chat"
    >
      <h2 class="osp-section-head">Chat</h2>
      <div class="osp-card">
        <div class="osp-row osp-row-last">
          <div class="osp-row-left">
            <div class="osp-row-name">
              Conversation steps
              <Show when={props.savedKey === 'conversationSteps'}>
                <span class="osp-saved">
                  <Check size={10} /> saved
                </span>
              </Show>
            </div>
            <div class="osp-row-desc">
              Choose whether completed tool worklogs stay collapsed (Default) or expanded (Verbose).
            </div>
          </div>
          <div class="osp-row-right">
            <Show when={!isDefault()}>
              <button
                class="osp-reset-btn"
                type="button"
                onClick={() => props.onReset()}
                title="Reset to default"
                aria-label="Reset Conversation steps"
              >
                <RotateCcw size={11} />
              </button>
            </Show>
            <div
              class="osp-segmented"
              role="radiogroup"
              aria-label="Conversation steps"
              onKeyDown={(event) => {
                if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                  event.preventDefault()
                  moveOption(1, event.currentTarget)
                } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  moveOption(-1, event.currentTarget)
                }
              }}
            >
              <For each={CONVERSATION_STEPS_OPTIONS}>
                {(option) => {
                  const selected = () => props.value === option.value
                  return (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={selected() ? 'true' : 'false'}
                      tabindex={selected() ? 0 : -1}
                      class={`osp-seg-btn${selected() ? ' is-active' : ''}`}
                      onClick={() => props.onSave(option.value)}
                    >
                      {option.label}
                    </button>
                  )
                }}
              </For>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
