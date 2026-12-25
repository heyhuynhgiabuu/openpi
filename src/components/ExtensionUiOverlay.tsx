import { useExtensionUiDialog } from '../hooks/useExtensionUiDialog'
import { isDockedConfirmGate, isInlineSubagentGate } from '../lib/extensionUiStore'
import { useOverlayRegistration } from '../lib/overlayState'
import { ExtensionUiDialog } from './ExtensionUiDialog'

export interface ExtensionUiOverlayProps {
  /** Active root conversation id when a session workspace is visible (null on Welcome/Homescreen). */
  activeRootConversationId?: number | null
  /** Active conversation id whose `confirm` gates dock above `<Composer>` (null when hidden/expanded). */
  dockedConfirmConversationId?: number | null
  /** Suppresses all `confirm` gates in the global modal when MobileInbox renders every confirm gate inline. */
  suppressAllConfirmGates?: boolean
}

/** Global overlay for Pi extension ctx.ui.confirm / select / input (RPC bridge). */
export function ExtensionUiOverlay(props: ExtensionUiOverlayProps) {
  const dialog = useExtensionUiDialog({
    suppress: (req) =>
      req.method === 'ask_question' ||
      (props.suppressAllConfirmGates === true && req.method === 'confirm') ||
      isInlineSubagentGate(req, props.activeRootConversationId ?? null) ||
      isDockedConfirmGate(req, props.dockedConfirmConversationId ?? null),
  })
  useOverlayRegistration(() => dialog.request() !== null)

  return (
    <ExtensionUiDialog
      request={dialog.request()}
      onCancel={dialog.dismiss}
      onConfirm={(confirmed, rememberScope) =>
        dialog.respond(rememberScope ? { confirmed, rememberScope } : { confirmed })
      }
      onSelect={(value) => dialog.respond(value ? { value } : { cancelled: true })}
      onInput={(value) => dialog.respond(value ? { value } : { cancelled: true })}
      onApply={(approved, remember) => dialog.respond({ approved, remember })}
    />
  )
}
