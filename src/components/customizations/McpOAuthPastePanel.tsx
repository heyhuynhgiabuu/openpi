import { ExternalLink } from '@/lib/icons'
import { createMemo, createSignal, Show } from 'solid-js'
import { isSafeOAuthAuthorizationUrl } from '../../lib/mcpOAuthUrl'
import { Button } from '../ui/button'

interface McpOAuthPastePanelProps {
  serverName: string
  authorizationUrl: string
  submitting: boolean
  onSubmit: (redirectUrl: string) => Promise<boolean>
}

export function McpOAuthPastePanel(props: McpOAuthPastePanelProps) {
  const [redirectInput, setRedirectInput] = createSignal('')
  const safeUrl = createMemo(() =>
    isSafeOAuthAuthorizationUrl(props.authorizationUrl) ? props.authorizationUrl : null
  )
  const submitDisabled = createMemo(() => props.submitting || redirectInput().trim().length === 0)

  const handleSubmit = (event: Event) => {
    event.preventDefault()
    const trimmed = redirectInput().trim()
    if (!trimmed || props.submitting) return
    void props.onSubmit(trimmed).then((ok) => {
      if (ok) setRedirectInput('')
    })
  }

  return (
    <form
      class="mcp-oauth-paste-panel"
      aria-label={`Complete OAuth sign-in for ${props.serverName}`}
      onSubmit={handleSubmit}
    >
      <div class="mcp-oauth-paste-head">
        <span class="mcp-server-note">
          Finish signing in in your browser. If the redirect cannot reach this host, paste the full
          callback URL below.
        </span>
        <Show when={safeUrl()}>
          {(url) => (
            <a class="mcp-oauth-open-link" href={url()} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={12} />
              <span>Open authorization page</span>
            </a>
          )}
        </Show>
      </div>
      <div class="mcp-oauth-paste-row">
        <input
          type="text"
          class="mcp-oauth-paste-input"
          autocomplete="off"
          spellcheck={false}
          aria-label={`Redirect URL for ${props.serverName}`}
          placeholder="Paste redirect URL (http://127.0.0.1:...)"
          value={redirectInput()}
          disabled={props.submitting}
          onInput={(e) => setRedirectInput(e.currentTarget.value)}
        />
        <Button type="submit" variant="default" size="sm" disabled={submitDisabled()}>
          <span>{props.submitting ? 'Completing…' : 'Complete sign-in'}</span>
        </Button>
      </div>
    </form>
  )
}
