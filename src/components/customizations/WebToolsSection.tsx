import { createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import {
  WEB_SEARCH_PROVIDERS,
  type WebSearchProvider,
  type WebToolsMutationResult,
  type WebToolsStatus,
} from '../../lib/webToolsTypes'
import { Button } from '../ui/button'

interface WebToolsSectionProps {
  highlighted?: boolean
  onError?: (message: string) => void
}

function providerMeta(id: WebSearchProvider) {
  return WEB_SEARCH_PROVIDERS.find((item) => item.id === id) ?? WEB_SEARCH_PROVIDERS[0]
}

const statusDot = (active: boolean) => (
  <span class={`mcp-status-dot ${active ? 'is-active' : 'is-disabled'}`} aria-hidden="true" />
)
const statusPill = (active: boolean, on: string, off: string) => (
  <span class={`mcp-pill${active ? ' mcp-pill-success' : ''}`}>{active ? on : off}</span>
)
function FeedbackSpan(props: { msg: { kind: 'ok' | 'err'; text: string } }) {
  return (
    <span
      class={`osp-web-feedback${props.msg.kind === 'err' ? ' is-error' : ''}`}
      role={props.msg.kind === 'err' ? 'alert' : 'status'}
    >
      {props.msg.text}
    </span>
  )
}

export function WebToolsSection(props: WebToolsSectionProps) {
  const [status, setStatus] = createSignal<WebToolsStatus | null>(null)
  const [provider, setProvider] = createSignal<WebSearchProvider>('none')
  const [searxngUrl, setSearxngUrl] = createSignal('')
  const [apiKeyDraft, setApiKeyDraft] = createSignal('')
  const [dirty, setDirty] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [feedback, setFeedback] = createSignal<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const fetchActive = createMemo(() => status()?.fetchEnabled !== false)
  const searchConfigured = createMemo(() => Boolean(status()?.search.configured))
  const selectedMeta = createMemo(() => providerMeta(provider()))
  const hasSavedKey = createMemo(
    () => status()?.search.provider === provider() && Boolean(status()?.search.hasApiKey)
  )
  const canClear = createMemo(() => {
    const s = status()
    return s !== null && (s.search.provider !== 'none' || s.search.hasApiKey)
  })
  const cipherUnavailable = createMemo(() => status()?.search.cipherAvailable === false)
  const showActions = createMemo(() => provider() !== 'none' || dirty() || canClear())
  const showConfigForm = createMemo(() => showActions() || Boolean(status()?.search.error))
  const showStatusRow = createMemo(() => !showConfigForm() && feedback() !== null)
  let mutated = false

  const applyStatus = (next: WebToolsStatus, forceDrafts = false) => {
    setStatus(next)
    if (forceDrafts || !dirty()) {
      setProvider(next.search.provider)
      setSearxngUrl(next.search.searxngUrl ?? '')
      setApiKeyDraft('')
    }
  }

  onSettled(() => {
    let disposed = false
    if (typeof window.openpi?.getWebToolsStatus !== 'function') return
    void window.openpi
      .getWebToolsStatus()
      .then((next) => (!disposed && !mutated ? applyStatus(next, false) : undefined))
      .catch((err) => {
        if (!disposed && !mutated)
          props.onError?.(err instanceof Error ? err.message : 'Failed to load web tools status.')
      })
    return () => {
      disposed = true
    }
  })

  const runMutation = async (
    action: () => Promise<WebToolsMutationResult>,
    fallbackErr: string,
    successText: string
  ) => {
    setBusy(true)
    setFeedback(null)
    try {
      const result = await action()
      if (!result.ok) {
        const msg = result.error ?? fallbackErr
        setFeedback({ kind: 'err', text: msg })
        props.onError?.(msg)
        return
      }
      if (result.status) {
        mutated = true
        setDirty(false)
        applyStatus(result.status, true)
      }
      setFeedback({ kind: 'ok', text: successText })
    } catch (err) {
      const msg = err instanceof Error ? err.message : fallbackErr
      setFeedback({ kind: 'err', text: msg })
      props.onError?.(msg)
    } finally {
      setBusy(false)
    }
  }

  const handleSave = () => {
    const next = provider()
    const key = apiKeyDraft().trim()
    return runMutation(
      () =>
        window.openpi.saveWebSearchConfig({
          provider: next,
          apiKey: key || undefined,
          keepExistingKey: next !== 'none' && !key && hasSavedKey(),
          searxngUrl: next === 'searxng' ? searxngUrl().trim() : undefined,
        }),
      'Failed to save web search settings.',
      next === 'none' ? 'Web search disabled.' : 'Web search saved.'
    )
  }

  const handleClear = () =>
    runMutation(
      () => window.openpi.clearWebSearchConfig(),
      'Failed to clear web search settings.',
      'Web search credentials cleared.'
    )

  return (
    <section
      class={`osp-section${props.highlighted ? ' is-search-highlight' : ''}`}
      data-setting-section="web-tools"
      aria-label="Web tools"
    >
      <h2 class="osp-section-head">Web Tools</h2>
      <div class="osp-card">
        <div class="osp-row">
          <div class="osp-row-left">
            <div class="osp-row-name">
              {statusDot(fetchActive())}
              <span>Web Fetch</span>
              <code class="osp-pill-muted">web_fetch</code>
            </div>
            <div class="osp-row-desc">
              Zero-config SSRF-pinned fetcher with HTML-to-Markdown cleanup. Governed by host rules
              in Settings → Permissions.
            </div>
          </div>
          <div class="osp-row-right">{statusPill(fetchActive(), 'Active', 'Disabled')}</div>
        </div>
        <div class={`osp-row${!showConfigForm() && !showStatusRow() ? ' osp-row-last' : ''}`}>
          <div class="osp-row-left">
            <div class="osp-row-name">
              {statusDot(searchConfigured())}
              <span>Web Search</span>
              <code class="osp-pill-muted">web_search</code>
              {statusPill(searchConfigured(), 'Active', 'Off')}
            </div>
            <div class="osp-row-desc">
              Optional BYOK search tool; hidden from agents until configured. Keys are stored in the
              OS keychain and respect Network Egress rules when enabled in Permissions.
            </div>
          </div>
          <div class="osp-row-right">
            <select
              aria-label="Web search provider"
              class="osp-select"
              value={provider()}
              disabled={busy()}
              onChange={(e) => {
                const next = WEB_SEARCH_PROVIDERS.find((p) => p.id === e.currentTarget.value)
                const nextId = next?.id ?? 'none'
                setDirty(nextId !== 'none' || canClear() || status() === null)
                setProvider(nextId)
                setApiKeyDraft('')
                setFeedback(null)
              }}
            >
              <For each={WEB_SEARCH_PROVIDERS}>
                {(item) => <option value={item.id}>{item.label}</option>}
              </For>
            </select>
          </div>
        </div>
        <Show when={showConfigForm()}>
          <form
            class="mcp-form osp-web-form"
            novalidate
            onSubmit={(e) => {
              e.preventDefault()
              void handleSave()
            }}
          >
            <Show when={status()?.search.error}>
              {(errMsg) => (
                <div class="mcp-form-error" role="alert">
                  {errMsg()}
                </div>
              )}
            </Show>
            <Show when={provider() !== 'none'}>
              <div class="mcp-form-grid">
                <Show when={provider() === 'searxng'}>
                  <div class="mcp-form-field">
                    <label class="mcp-form-label" for="web-search-searxng-url">
                      SearXNG base URL
                    </label>
                    <input
                      id="web-search-searxng-url"
                      type="url"
                      class="mcp-form-input mcp-form-mono"
                      aria-label="SearXNG base URL"
                      autocapitalize="none"
                      spellcheck={false}
                      placeholder="http://localhost:8080"
                      value={searxngUrl()}
                      disabled={busy()}
                      onInput={(e) => {
                        setDirty(true)
                        setSearxngUrl(e.currentTarget.value)
                      }}
                    />
                  </div>
                </Show>
                <div class="mcp-form-field">
                  <label class="mcp-form-label" for="web-search-api-key">
                    API key{selectedMeta().requiresApiKey ? ' (required)' : ' (optional)'}
                    <Show when={hasSavedKey()}>
                      {' · '}
                      <strong>Saved in OS keychain</strong>
                    </Show>
                  </label>
                  <input
                    id="web-search-api-key"
                    type="password"
                    class="mcp-form-input mcp-form-mono"
                    aria-label="Web search API key"
                    aria-describedby={cipherUnavailable() ? 'web-search-keychain-alert' : undefined}
                    autocomplete="off"
                    autocapitalize="none"
                    spellcheck={false}
                    placeholder={hasSavedKey() ? 'Leave blank to keep saved key' : 'Enter API key'}
                    value={apiKeyDraft()}
                    disabled={busy() || cipherUnavailable()}
                    onInput={(e) => {
                      setDirty(true)
                      setApiKeyDraft(e.currentTarget.value)
                    }}
                  />
                </div>
              </div>
              <Show when={cipherUnavailable()}>
                <div id="web-search-keychain-alert" class="mcp-form-error" role="alert">
                  OS keychain encryption is unavailable on this machine; API keys cannot be saved or
                  decrypted.
                </div>
              </Show>
            </Show>
            <div class="mcp-form-actions">
              <Show when={feedback()}>{(msg) => <FeedbackSpan msg={msg()} />}</Show>
              <Show when={canClear()}>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy()}
                  onClick={() => void handleClear()}
                >
                  Clear
                </Button>
              </Show>
              <Show when={showActions()}>
                <Button type="submit" size="sm" disabled={busy()}>
                  Save
                </Button>
              </Show>
            </div>
          </form>
        </Show>
        <Show when={showStatusRow() && feedback()}>
          {(msg) => (
            <div class="osp-web-status-row">
              <FeedbackSpan msg={msg()} />
            </div>
          )}
        </Show>
      </div>
    </section>
  )
}
