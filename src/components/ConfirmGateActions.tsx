import { For, Show } from 'solid-js'
import type { ConfirmRememberOption, PermissionRememberScope } from '../lib/extensionUiTypes'

export interface ConfirmGateActionsProps {
  rememberOptions?: readonly ConfirmRememberOption[]
  onConfirm: (confirmed: boolean, rememberScope?: PermissionRememberScope) => void
  onCancel?: () => void
  showCancel?: boolean
}

/**
 * Shared confirmation action buttons for both modal (`ExtensionUiDialog`) and
 * inline subagent (`SubagentInlineGateCard`) permission gates.
 */
export function ConfirmGateActions(props: ConfirmGateActionsProps) {
  return (
    <Show
      when={props.rememberOptions && props.rememberOptions.length > 0}
      fallback={
        <>
          <Show when={props.showCancel === true && props.onCancel}>
            <button type="button" class="ask-btn ask-btn-ghost" onClick={() => props.onCancel?.()}>
              Cancel
            </button>
          </Show>
          <button
            type="button"
            class="ask-btn ask-btn-secondary"
            onClick={() => props.onConfirm(false)}
          >
            No
          </button>
          <button
            type="button"
            class="ask-btn ask-btn-primary"
            onClick={() => props.onConfirm(true)}
          >
            Yes
          </button>
        </>
      }
    >
      <button type="button" class="ask-btn ask-btn-ghost" onClick={() => props.onConfirm(false)}>
        Deny
      </button>
      <For each={props.rememberOptions ?? []}>
        {(opt) => (
          <button
            type="button"
            class="ask-btn ask-btn-secondary"
            onClick={() => props.onConfirm(true, opt.scope)}
          >
            {opt.label}
          </button>
        )}
      </For>
      <button
        type="button"
        class="ask-btn ask-btn-primary"
        onClick={() => props.onConfirm(true, 'once')}
      >
        Allow once
      </button>
    </Show>
  )
}
