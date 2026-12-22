import { LogIn, LogOut, X } from '@/lib/icons'
import { createMemo, createSignal, Show } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import type { McpServerStatus } from '../../lib/ipc'
import { Button } from '../ui/button'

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
  const signInVariant = createMemo(() => (isAuthRequired() ? 'default' : 'secondary'))
  const actionDisabled = createMemo(() => Boolean(props.disabled || signingOut()))
  const signInUnavailable = createMemo(() => runtimeCapabilities().isWebMode)
  const signInDisabled = createMemo(() => actionDisabled() || signInUnavailable())
  const signInTitle = createMemo(() =>
    signInUnavailable() ? 'MCP OAuth sign-in in Web mode is not available yet' : undefined
  )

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
      <Show
        when={isSigningIn()}
        fallback={
          <>
            <Button
              type="button"
              variant={signInVariant()}
              size="sm"
              disabled={signInDisabled()}
              title={signInTitle()}
              onClick={() => void handleSignIn()}
            >
              <LogIn size={12} />
              <span>{isSignedIn() ? 'Reconnect' : 'Sign in'}</span>
            </Button>
            <Show when={isSignedIn() || isAuthRequired()}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={actionDisabled()}
                onClick={() => void handleSignOut()}
              >
                <LogOut size={12} />
                <span>{signingOut() ? 'Signing out…' : 'Sign out'}</span>
              </Button>
            </Show>
          </>
        }
      >
        <Button type="button" variant="secondary" size="sm" onClick={() => void handleCancel()}>
          <X size={12} />
          <span>Cancel sign-in</span>
        </Button>
      </Show>
    </Show>
  )
}
