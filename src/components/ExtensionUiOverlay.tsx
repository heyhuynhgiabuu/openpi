import { useExtensionUiDialog } from '../hooks/useExtensionUiDialog'
import { useOverlayRegistration } from '../lib/overlayState'
import { ExtensionUiDialog } from './ExtensionUiDialog'

/** Global overlay for Pi extension ctx.ui.confirm / select / input (RPC bridge). */
export function ExtensionUiOverlay() {
  const dialog = useExtensionUiDialog()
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
