import { ShieldAlert } from '@/lib/icons'
import { Show } from 'solid-js'
import type { ConfirmExtensionUiRequest } from '../../lib/extensionUiStore'
import type { PermissionRememberScope } from '../../lib/extensionUiTypes'
import { ConfirmGateActions } from '../ConfirmGateActions'

export interface SubagentInlineGateCardProps {
  request: ConfirmExtensionUiRequest
  queuedCount?: number
  onConfirm: (confirmed: boolean, rememberScope?: PermissionRememberScope) => void
  onCancel: () => void
}

/**
 * Inline approval card rendered inside `SubagentInspectorTab` above `SubagentComposer`.
 * Always renders the full `request.title` and `request.message` so the user inspects
 * the exact command, path, or target before approving.
 */
export function SubagentInlineGateCard(props: SubagentInlineGateCardProps) {
  return (
    <section
      class="subagent-gate-card"
      role="region"
      aria-label={props.request.title || 'Subagent approval required'}
    >
      <div class="subagent-gate-header">
        <ShieldAlert size={14} class="subagent-gate-icon" aria-hidden="true" />
        <span class="subagent-gate-title">{props.request.title}</span>
        <Show when={(props.queuedCount ?? 1) > 1}>
          <span class="subagent-gate-queue-badge">+{Number(props.queuedCount) - 1} more</span>
        </Show>
      </div>
      <Show when={props.request.message}>
        {(msg) => <pre class="subagent-gate-message">{msg()}</pre>}
      </Show>
      <div class="subagent-gate-actions">
        <ConfirmGateActions
          rememberOptions={props.request.rememberOptions}
          onConfirm={props.onConfirm}
          onCancel={props.onCancel}
        />
      </div>
    </section>
  )
}
