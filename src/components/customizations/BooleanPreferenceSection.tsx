import { Check, RotateCcw } from '@/lib/icons'
import { For, Show } from 'solid-js'

interface BooleanPreferenceItem<Key extends string> {
  key: Key
  label: string
  description: string
  defaultValue: boolean
}

interface BooleanPreferenceSectionProps<Key extends string> {
  title: string
  sectionId?: string
  highlighted?: boolean
  items: readonly BooleanPreferenceItem<Key>[]
  values: Record<Key, boolean>
  savedKey: string | null
  onSave: (key: Key, value: boolean) => void
  onReset: (key: Key) => void
}

/** Generic over the key so callers pass their own key union instead of casting. */
export function BooleanPreferenceSection<Key extends string>(
  props: BooleanPreferenceSectionProps<Key>
) {
  return (
    <section
      class={`osp-section${props.highlighted ? ' is-search-highlight' : ''}`}
      data-setting-section={props.sectionId}
    >
      <h2 class="osp-section-head">{props.title}</h2>
      <div class="osp-card">
        <For each={props.items}>
          {(field, i) => {
            const on = () => props.values[field.key]
            const isDefault = () => on() === field.defaultValue
            const justSaved = () => props.savedKey === field.key
            return (
              <div class={`osp-row${i() === props.items.length - 1 ? ' osp-row-last' : ''}`}>
                <div class="osp-row-left">
                  <div class="osp-row-name">
                    {field.label}
                    <Show when={justSaved()}>
                      <span class="osp-saved">
                        <Check size={10} /> saved
                      </span>
                    </Show>
                  </div>
                  <div class="osp-row-desc">{field.description}</div>
                </div>
                <div class="osp-row-right">
                  <Show when={!isDefault()}>
                    <button
                      class="osp-reset-btn"
                      type="button"
                      onClick={() => props.onReset(field.key)}
                      title="Reset to default"
                      aria-label={`Reset ${field.label}`}
                    >
                      <RotateCcw size={11} />
                    </button>
                  </Show>
                  <button
                    class={`osp-toggle${on() ? ' is-on' : ''}`}
                    type="button"
                    onClick={() => props.onSave(field.key, !on())}
                    role="switch"
                    aria-checked={on() ? 'true' : 'false'}
                    aria-label={field.label}
                  >
                    <span class="osp-toggle-thumb" />
                  </button>
                </div>
              </div>
            )
          }}
        </For>
      </div>
    </section>
  )
}
