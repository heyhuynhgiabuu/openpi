import { Check, ChevronDown, ChevronRight, RotateCcw } from '@/lib/icons'
import { createSignal, createTrackedEffect, For, Show } from 'solid-js'
import {
  type AppearancePreferences,
  CONVERSATION_WIDTH_OPTIONS,
  type ConversationWidthPreference,
  DEFAULT_APPEARANCE_PREFERENCES,
} from '../../lib/appearancePreferences'

const ADVANCED_SECTION_IDS: ReadonlySet<string> = new Set([
  'chat-layout',
  'side-panel',
  'accessibility',
])

interface AppearanceAdvancedSectionProps {
  prefs: AppearancePreferences
  targetSectionId: string | null
  highlightedSectionId: string | null
  savedKey: string | null
  onSave: <K extends keyof AppearancePreferences>(key: K, value: AppearancePreferences[K]) => void
  onReset: (key: keyof AppearancePreferences) => void
}

function ToggleRow(props: {
  label: string
  description: string
  checked: boolean
  defaultValue: boolean
  saved: boolean
  isLast?: boolean
  onToggle: (next: boolean) => void
  onReset: () => void
}) {
  return (
    <div class={`osp-row${props.isLast ? ' osp-row-last' : ''}`}>
      <div class="osp-row-left">
        <div class="osp-row-name">
          {props.label}
          <Show when={props.saved}>
            <span class="osp-saved">
              <Check size={10} /> saved
            </span>
          </Show>
        </div>
        <div class="osp-row-desc">{props.description}</div>
      </div>
      <div class="osp-row-right">
        <Show when={props.checked !== props.defaultValue}>
          <button
            class="osp-reset-btn"
            type="button"
            onClick={() => props.onReset()}
            title="Reset to default"
            aria-label={`Reset ${props.label}`}
          >
            <RotateCcw size={11} />
          </button>
        </Show>
        <button
          type="button"
          role="switch"
          aria-checked={props.checked ? 'true' : 'false'}
          aria-label={props.label}
          class={`osp-toggle${props.checked ? ' is-on' : ''}`}
          onClick={() => props.onToggle(!props.checked)}
        >
          <span class="osp-toggle-thumb" />
        </button>
      </div>
    </div>
  )
}

export function AppearanceAdvancedSection(props: AppearanceAdvancedSectionProps) {
  const [open, setOpen] = createSignal(false)

  // Auto-expand before MutationObserver looks for searched child sections.
  createTrackedEffect(() => {
    const id = props.targetSectionId
    if (id && ADVANCED_SECTION_IDS.has(id)) setOpen(true)
  })

  const moveWidth = (dir: number, groupEl: HTMLDivElement) => {
    const idx = CONVERSATION_WIDTH_OPTIONS.findIndex(
      (o) => o.value === props.prefs.conversationWidth
    )
    const current = idx >= 0 ? idx : 0
    const nextIdx =
      (current + dir + CONVERSATION_WIDTH_OPTIONS.length) % CONVERSATION_WIDTH_OPTIONS.length
    const next = CONVERSATION_WIDTH_OPTIONS[nextIdx]
    if (!next) return
    props.onSave('conversationWidth', next.value)
    groupEl.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIdx]?.focus()
  }

  return (
    <div class="osp-advanced-wrap">
      <button
        type="button"
        class="osp-advanced-toggle"
        aria-expanded={open() ? 'true' : 'false'}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>Advanced Settings</span>
        <Show when={open()} fallback={<ChevronRight size={13} />}>
          <ChevronDown size={13} />
        </Show>
      </button>

      <Show when={open()}>
        <section
          class={`osp-section${props.highlightedSectionId === 'chat-layout' ? ' is-search-highlight' : ''}`}
          data-setting-section="chat-layout"
        >
          <h2 class="osp-section-head">Chat Layout</h2>
          <div class="osp-card">
            <div class="osp-row">
              <div class="osp-row-left">
                <div class="osp-row-name">
                  Conversation width
                  <Show when={props.savedKey === 'conversationWidth'}>
                    <span class="osp-saved">
                      <Check size={10} /> saved
                    </span>
                  </Show>
                </div>
                <div class="osp-row-desc">
                  Configure the maximum width of the conversation panel and composer.
                </div>
              </div>
              <div class="osp-row-right">
                <Show
                  when={
                    props.prefs.conversationWidth !==
                    DEFAULT_APPEARANCE_PREFERENCES.conversationWidth
                  }
                >
                  <button
                    class="osp-reset-btn"
                    type="button"
                    onClick={() => props.onReset('conversationWidth')}
                    title="Reset to default"
                    aria-label="Reset Conversation width"
                  >
                    <RotateCcw size={11} />
                  </button>
                </Show>
                <div
                  class="osp-segmented"
                  role="radiogroup"
                  aria-label="Conversation width"
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                      e.preventDefault()
                      moveWidth(1, e.currentTarget)
                    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                      e.preventDefault()
                      moveWidth(-1, e.currentTarget)
                    }
                  }}
                >
                  <For each={CONVERSATION_WIDTH_OPTIONS}>
                    {(option) => {
                      const selected = () => props.prefs.conversationWidth === option.value
                      return (
                        <button
                          type="button"
                          role="radio"
                          aria-checked={selected() ? 'true' : 'false'}
                          tabindex={selected() ? 0 : -1}
                          class={`osp-seg-btn${selected() ? ' is-active' : ''}`}
                          onClick={() =>
                            props.onSave(
                              'conversationWidth',
                              option.value as ConversationWidthPreference
                            )
                          }
                        >
                          {option.label}
                        </button>
                      )
                    }}
                  </For>
                </div>
              </div>
            </div>

            <ToggleRow
              label="Context and quota indicator"
              description="Show how full the context window is next to the model picker in the composer."
              checked={props.prefs.showContextIndicator}
              defaultValue={DEFAULT_APPEARANCE_PREFERENCES.showContextIndicator}
              saved={props.savedKey === 'showContextIndicator'}
              isLast
              onToggle={(next) => props.onSave('showContextIndicator', next)}
              onReset={() => props.onReset('showContextIndicator')}
            />
          </div>
        </section>

        <section
          class={`osp-section${props.highlightedSectionId === 'side-panel' ? ' is-search-highlight' : ''}`}
          data-setting-section="side-panel"
        >
          <h2 class="osp-section-head">Side Panel</h2>
          <div class="osp-card">
            <ToggleRow
              label="Floating chat input"
              description="Show a floating input bar at the bottom when the side panel is maximized."
              checked={props.prefs.floatingChatInput}
              defaultValue={DEFAULT_APPEARANCE_PREFERENCES.floatingChatInput}
              saved={props.savedKey === 'floatingChatInput'}
              isLast
              onToggle={(next) => props.onSave('floatingChatInput', next)}
              onReset={() => props.onReset('floatingChatInput')}
            />
          </div>
        </section>

        <section
          class={`osp-section${props.highlightedSectionId === 'accessibility' ? ' is-search-highlight' : ''}`}
          data-setting-section="accessibility"
        >
          <h2 class="osp-section-head">Accessibility</h2>
          <div class="osp-card">
            <ToggleRow
              label="Reduce motion"
              description="Disable animations and smooth transitions across OpenPi."
              checked={props.prefs.reduceMotion}
              defaultValue={DEFAULT_APPEARANCE_PREFERENCES.reduceMotion}
              saved={props.savedKey === 'reduceMotion'}
              onToggle={(next) => props.onSave('reduceMotion', next)}
              onReset={() => props.onReset('reduceMotion')}
            />
            <ToggleRow
              label="Screen reader mode"
              description="Enable xterm.js screen reader mode for accessible terminal output."
              checked={props.prefs.screenReaderMode}
              defaultValue={DEFAULT_APPEARANCE_PREFERENCES.screenReaderMode}
              saved={props.savedKey === 'screenReaderMode'}
              isLast
              onToggle={(next) => props.onSave('screenReaderMode', next)}
              onReset={() => props.onReset('screenReaderMode')}
            />
          </div>
        </section>
      </Show>
    </div>
  )
}
