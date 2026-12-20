import { ShieldAlert } from '@/lib/icons'
import { createMemo, createUniqueId, onCleanup, Show } from 'solid-js'
import {
  type ConfirmExtensionUiRequest,
  dockedConfirmGatesForConversation,
  useExtensionUiStore,
} from '../../lib/extensionUiStore'
import type { PermissionRememberScope } from '../../lib/extensionUiTypes'
import { ConfirmGateActions } from '../ConfirmGateActions'

interface ConfirmGateCardProps {
  request: ConfirmExtensionUiRequest
  queuedCount: number
  onConfirm: (confirmed: boolean, rememberScope?: PermissionRememberScope) => void
}

function ConfirmGateCard(props: ConfirmGateCardProps) {
  const titleId = createUniqueId()
  let sectionEl: HTMLElement | undefined

  const handleCardKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    // Prevent global `interruptAgent` (`Escape`) without silently denying a durable gate.
    event.preventDefault()
    event.stopPropagation()
  }

  onCleanup(() => sectionEl?.removeEventListener('keydown', handleCardKeyDown))
  const attachKeyDown = (el: HTMLElement) => {
    sectionEl?.removeEventListener('keydown', handleCardKeyDown)
    sectionEl = el
    el.addEventListener('keydown', handleCardKeyDown)
  }

  return (
    <section
      ref={attachKeyDown}
      class="ask-dock-wrap"
      role="alertdialog"
      aria-labelledby={props.request.title ? titleId : undefined}
      aria-label={props.request.title ? undefined : 'Approval required'}
      tabindex={-1}
    >
      <div class="ask-dock-card confirm-dock-card">
        <div class="confirm-dock-header">
          <ShieldAlert size={14} class="confirm-dock-icon" aria-hidden="true" />
          <span id={titleId} class="confirm-dock-title">
            {props.request.title}
          </span>
          <Show when={props.queuedCount > 1}>
            <span class="confirm-dock-queue-badge">+{props.queuedCount - 1} more</span>
          </Show>
        </div>
        <Show when={props.request.message}>
          {(msg) => (
            <div class="confirm-dock-body">
              <pre class="ask-modal-code">{msg()}</pre>
            </div>
          )}
        </Show>
        <div class="confirm-dock-actions">
          <ConfirmGateActions
            rememberOptions={props.request.rememberOptions}
            onConfirm={props.onConfirm}
          />
        </div>
      </div>
    </section>
  )
}

export interface ConfirmGateDockProps {
  activeConversationId: number | null
}

/** Non-modal permission gate card docked directly above `<Composer>` for the active conversation. */
export function ConfirmGateDock(props: ConfirmGateDockProps) {
  const uiStore = useExtensionUiStore()
  const activeGates = createMemo(() =>
    dockedConfirmGatesForConversation(uiStore.queue(), props.activeConversationId)
  )

  return (
    <Show when={activeGates()[0]} keyed>
      {(req) => (
        <ConfirmGateCard
          request={req}
          queuedCount={activeGates().length}
          onConfirm={(confirmed, rememberScope) =>
            uiStore.respondById(
              req.id,
              rememberScope ? { confirmed, rememberScope } : { confirmed }
            )
          }
        />
      )}
    </Show>
  )
}
