import { Check, RotateCcw } from '@/lib/icons'
import { For, Show } from 'solid-js'
import {
  POLICY_PREFERENCES,
  type PolicyPreferenceKey,
  type PolicyPreferences,
} from '../../lib/policyPreferences'

interface PermissionsPolicyTogglesProps {
  policyPrefs: PolicyPreferences
  savedKey: string | null
  disabled?: boolean
  onSavePolicyPref: (key: PolicyPreferenceKey, value: boolean) => void
  onResetPolicyPref: (key: PolicyPreferenceKey) => void
}

export function PermissionsPolicyToggles(props: PermissionsPolicyTogglesProps) {
  return (
    <For each={POLICY_PREFERENCES}>
      {(meta) => {
        const val = () => props.policyPrefs[meta.key]
        const isCustom = () => val() !== meta.defaultValue
        return (
          <div class="osp-row">
            <div class="osp-row-left">
              <div class="osp-row-name">
                {meta.label}
                <Show when={props.savedKey === meta.key}>
                  <span class="osp-saved">
                    <Check size={10} /> saved
                  </span>
                </Show>
              </div>
              <div class="osp-row-desc">{meta.description}</div>
            </div>
            <div class="osp-row-right">
              <Show when={isCustom()}>
                <button
                  type="button"
                  class="osp-reset-btn"
                  title="Reset to default"
                  disabled={props.disabled}
                  onClick={() => props.onResetPolicyPref(meta.key)}
                >
                  <RotateCcw size={11} />
                </button>
              </Show>
              <button
                type="button"
                class={`osp-toggle${val() ? ' is-on' : ''}`}
                disabled={props.disabled}
                onClick={() => props.onSavePolicyPref(meta.key, !val())}
                role="switch"
                aria-checked={val() ? 'true' : 'false'}
                aria-label={meta.label}
              >
                <span class="osp-toggle-thumb" />
              </button>
            </div>
          </div>
        )
      }}
    </For>
  )
}
