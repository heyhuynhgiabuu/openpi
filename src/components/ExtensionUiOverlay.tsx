import { useExtensionUiDialog } from '../hooks/useExtensionUiDialog'
import { isInlineSubagentGate } from '../lib/extensionUiStore'
import { useOverlayRegistration } from '../lib/overlayState'
import { ExtensionUiDialog } from './ExtensionUiDialog'

export interface ExtensionUiOverlayProps {
  /** Active root conversation id when a session workspace is visible (null on Welcome/Homescreen). */
  activeRootConversationId?: number | null
}

/** Global overlay for Pi extension ctx.ui.confirm / select / input (RPC bridge). */
export function ExtensionUiOverlay(props: ExtensionUiOverlayProps) {
  const dialog = useExtensionUiDialog({
    suppress: (req) =>
      req.method === 'ask_question' ||
      isInlineSubagentGate(req, props.activeRootConversationId ?? null),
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
