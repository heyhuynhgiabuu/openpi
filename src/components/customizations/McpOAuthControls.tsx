import { createSignal, Show } from 'solid-js'
import type { McpServerStatus } from '../../lib/ipc'

interface McpOAuthControlsProps {
  server: McpServerStatus
  disabled?: boolean
  onChanged?: () => void
  onError?: (message: string) => void
}

export function McpOAuthControls(props: McpOAuthControlsProps) {
  const [signingInLocal, setSigningInLocal] = createSignal(false)
  const [signingOut, setSigningOut] = createSignal(false)

  const isSigningIn = () => signingInLocal() || props.server.oauthStatus === 'signing_in'
  const isSignedIn = () => props.server.oauthStatus === 'signed_in'
  const isAuthRequired = () => props.server.oauthStatus === 'sign_in_required'

  const handleSignIn = async () => {
    setSigningInLocal(true)
    try {
      const result = await window.openpi.signInMcpServer({ name: props.server.name })
      if (!result.ok && !result.cancelled && result.error) {
        props.onError?.(result.error)
      }
      props.onChanged?.()
    } catch (err) {
      props.onError?.(err instanceof Error ? err.message : 'MCP sign-in failed.')
    } finally {
      setSigningInLocal(false)
    }
  }

  const handleCancel = async () => {
    try {
      await window.openpi.cancelMcpSignIn({ name: props.server.name })
    } catch {
      // Best-effort cancel.
    }
  }

  const handleSignOut = async () => {
    setSigningOut(true)
    try {
      const result = await window.openpi.signOutMcpServer({ name: props.server.name })
      if (!result.ok && result.error) props.onError?.(result.error)
      props.onChanged?.()
    } catch (err) {
      props.onError?.(err instanceof Error ? err.message : 'MCP sign-out failed.')
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <Show when={props.server.oauthStatus && !props.server.blockedByTrust && props.server.enabled}>
      <Show when={isAuthRequired()}>
        <span class="extension-filter-count">Sign in required</span>
      </Show>
      <Show when={isSignedIn() && !isSigningIn()}>
        <span class="extension-filter-count">Signed in</span>
      </Show>
      <Show
        when={isSigningIn()}
        fallback={
          <>
            <button
              type="button"
              class="osp-btn"
              disabled={props.disabled || signingOut()}
              onClick={() => void handleSignIn()}
            >
              {isSignedIn() ? 'Reconnect' : 'Sign in'}
            </button>
            <Show when={isSignedIn() || isAuthRequired()}>
              <button
                type="button"
                class="osp-btn"
                disabled={props.disabled || signingOut()}
                onClick={() => void handleSignOut()}
              >
                {signingOut() ? 'Signing out…' : 'Sign out'}
              </button>
            </Show>
          </>
        }
      >
        <button type="button" class="osp-btn" onClick={() => void handleCancel()}>
          Cancel sign-in
        </button>
      </Show>
    </Show>
  )
}
