import { LogIn, LogOut, X } from '@/lib/icons'
import { createMemo, createSignal, onSettled, Show } from 'solid-js'
import type { McpServerStatus } from '../../lib/ipc'
import { isSafeOAuthAuthorizationUrl } from '../../lib/mcpOAuthUrl'
import { Button } from '../ui/button'
import { McpOAuthPastePanel } from './McpOAuthPastePanel'

interface McpOAuthControlsProps {
  server: McpServerStatus
  disabled?: boolean
  onChanged?: () => void
  onError?: (message: string) => void
}

interface PendingMcpAuth {
  readonly authorizationUrl: string
  readonly redirectUrl?: string
}

export function McpOAuthControls(props: McpOAuthControlsProps) {
  const [signingInLocal, setSigningInLocal] = createSignal(false)
  const [signingOut, setSigningOut] = createSignal(false)
  const [pendingAuth, setPendingAuth] = createSignal<PendingMcpAuth | null>(null)
  const [submittingRedirect, setSubmittingRedirect] = createSignal(false)
  let signInAttempt = 0
  let activeAttempt = 0

  const isSigningIn = () =>
    signingInLocal() || pendingAuth() !== null || props.server.oauthStatus === 'signing_in'
  const isSignedIn = () => props.server.oauthStatus === 'signed_in'
  const isAuthRequired = () => props.server.oauthStatus === 'sign_in_required'
  const signInVariant = createMemo(() => (isAuthRequired() ? 'default' : 'secondary'))
  const actionDisabled = createMemo(() => Boolean(props.disabled || signingOut()))

  onSettled(() => {
    const unsub = window.openpi.onMcpOAuthEvent?.((event) => {
      if (event.serverName !== props.server.name) return
      if (event.type === 'auth') {
        if (!isSafeOAuthAuthorizationUrl(event.authorizationUrl)) {
          props.onError?.('Authorization server returned an unsafe redirect URL.')
          return
        }
        setPendingAuth({ authorizationUrl: event.authorizationUrl, redirectUrl: event.redirectUrl })
        setSigningInLocal(true)
        return
      }
      activeAttempt = 0
      setPendingAuth(null)
      setSigningInLocal(false)
      setSubmittingRedirect(false)
      if (event.type === 'error') props.onError?.(event.message)
      props.onChanged?.()
    })
    return () => unsub?.()
  })

  const handleSignIn = async () => {
    const attempt = ++signInAttempt
    activeAttempt = attempt
    setSigningInLocal(true)
    let keepPending = false
    try {
      const result = await window.openpi.signInMcpServer({ name: props.server.name })
      if (attempt !== activeAttempt) return
      if (result.ok && result.pending && result.authorizationUrl) {
        if (!isSafeOAuthAuthorizationUrl(result.authorizationUrl)) {
          props.onError?.('Authorization server returned an unsafe redirect URL.')
          return
        }
        keepPending = true
        setPendingAuth({
          authorizationUrl: result.authorizationUrl,
          redirectUrl: result.redirectUrl,
        })
        window.open(result.authorizationUrl, '_blank', 'noopener,noreferrer')
        return
      }
      if (!result.ok && !result.cancelled && result.error) props.onError?.(result.error)
      props.onChanged?.()
    } catch (err) {
      if (attempt !== activeAttempt) return
      props.onError?.(err instanceof Error ? err.message : 'MCP sign-in failed.')
    } finally {
      if (attempt === activeAttempt) {
        if (!keepPending) {
          activeAttempt = 0
          setSigningInLocal(false)
        }
      }
    }
  }

  const handleSubmitRedirect = async (redirectUrl: string): Promise<boolean> => {
    if (!window.openpi.completeMcpSignIn) {
      props.onError?.('Manual redirect completion is unavailable in this runtime.')
      return false
    }
    setSubmittingRedirect(true)
    try {
      const result = await window.openpi.completeMcpSignIn({
        name: props.server.name,
        redirectUrl,
      })
      if (!result.ok) {
        if (result.error) props.onError?.(result.error)
        return false
      }
      return true
    } catch (err) {
      props.onError?.(err instanceof Error ? err.message : 'Failed to complete MCP sign-in.')
      return false
    } finally {
      setSubmittingRedirect(false)
    }
  }

  const handleCancel = async () => {
    try {
      const result = await window.openpi.cancelMcpSignIn({ name: props.server.name })
      if (!result.ok) {
        if (result.error) props.onError?.(result.error)
        return
      }
      activeAttempt = 0
      setPendingAuth(null)
      setSigningInLocal(false)
      setSubmittingRedirect(false)
      props.onChanged?.()
    } catch (err) {
      props.onError?.(err instanceof Error ? err.message : 'Failed to cancel MCP sign-in.')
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
              disabled={actionDisabled()}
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
        <Show when={pendingAuth()}>
          {(auth) => (
            <McpOAuthPastePanel
              serverName={props.server.name}
              authorizationUrl={auth().authorizationUrl}
              submitting={submittingRedirect()}
              onSubmit={(url) => handleSubmitRedirect(url)}
            />
          )}
        </Show>
      </Show>
    </Show>
  )
}
