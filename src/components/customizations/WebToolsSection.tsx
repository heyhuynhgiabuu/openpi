import { createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import {
  WEB_SEARCH_PROVIDERS,
  type WebSearchProvider,
  type WebToolsStatus,
} from '../../lib/webToolsTypes'
import { Button } from '../ui/button'

interface WebToolsSectionProps {
  onError?: (message: string) => void
}

function providerMeta(id: WebSearchProvider) {
  return WEB_SEARCH_PROVIDERS.find((item) => item.id === id) ?? WEB_SEARCH_PROVIDERS[0]
}

export function WebToolsSection(props: WebToolsSectionProps) {
  const [status, setStatus] = createSignal<WebToolsStatus | null>(null)
  const [provider, setProvider] = createSignal<WebSearchProvider>('none')
  const [searxngUrl, setSearxngUrl] = createSignal('')
  const [apiKeyDraft, setApiKeyDraft] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [feedback, setFeedback] = createSignal<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const selectedMeta = createMemo(() => providerMeta(provider()))
  const savedSameProvider = createMemo(() => status()?.search.provider === provider())
  const hasSavedKey = createMemo(() => savedSameProvider() && Boolean(status()?.search.hasApiKey))
  const canClear = createMemo(() => {
    const s = status()
    return s !== null && (s.search.provider !== 'none' || s.search.hasApiKey)
  })
  const cipherUnavailable = createMemo(() => status()?.search.cipherAvailable === false)

  const applyStatus = (next: WebToolsStatus, forceDrafts = false) => {
    setStatus(next)
    if (forceDrafts || !dirty) {
      setProvider(next.search.provider)
      setSearxngUrl(next.search.searxngUrl ?? '')
      setApiKeyDraft('')
    }
  }

  let dirty = false
  let mutated = false

  onSettled(() => {
    let disposed = false
    if (typeof window.openpi?.getWebToolsStatus !== 'function') return
    void window.openpi
      .getWebToolsStatus()
      .then((next) => {
        if (!disposed && !mutated) applyStatus(next, false)
      })
      .catch((err) => {
        if (!disposed && !mutated) {
          props.onError?.(err instanceof Error ? err.message : 'Failed to load web tools status.')
        }
      })
    return () => {
      disposed = true
    }
  })

  const handleSave = async () => {
    setBusy(true)
    setFeedback(null)
    try {
      const nextProvider = provider()
      const key = apiKeyDraft().trim()
      const result = await window.openpi.saveWebSearchConfig({
        provider: nextProvider,
        apiKey: key || undefined,
        keepExistingKey: nextProvider !== 'none' && !key && hasSavedKey(),
        searxngUrl: nextProvider === 'searxng' ? searxngUrl().trim() : undefined,
      })
      if (!result.ok) {
        const msg = result.error ?? 'Failed to save web search settings.'
        setFeedback({ kind: 'err', text: msg })
        props.onError?.(msg)
        return
      }
      if (result.status) {
        mutated = true
        dirty = false
        applyStatus(result.status, true)
      }
      setFeedback({
        kind: 'ok',
        text: nextProvider === 'none' ? 'Web search disabled.' : 'Web search saved.',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save web search settings.'
      setFeedback({ kind: 'err', text: msg })
      props.onError?.(msg)
    } finally {
      setBusy(false)
    }
  }

  const handleClear = async () => {
    setBusy(true)
    setFeedback(null)
    try {
      const result = await window.openpi.clearWebSearchConfig()
      if (!result.ok) {
        const msg = result.error ?? 'Failed to clear web search settings.'
        setFeedback({ kind: 'err', text: msg })
        props.onError?.(msg)
        return
      }
      if (result.status) {
        mutated = true
        dirty = false
        applyStatus(result.status, true)
      }
      setFeedback({ kind: 'ok', text: 'Web search credentials cleared.' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to clear web search settings.'
      setFeedback({ kind: 'err', text: msg })
      props.onError?.(msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section class="osp-section" data-setting-section="web-tools" aria-label="Web tools">
      <h2 class="osp-section-head">Web Tools</h2>
      <div class="osp-card">
        <div class="osp-row">
          <div class="osp-row-text">
            <div class="osp-row-label">
              Web Fetch (<code>web_fetch</code>)
            </div>
            <div class="osp-row-desc">
              Zero-config SSRF-pinned fetcher with HTML-to-Markdown cleanup. Governed by host rules
              in Settings → Permissions.
            </div>
          </div>
          <span class="mcp-pill mcp-pill-success">
            {status()?.fetchEnabled === false ? 'Disabled' : 'Active'}
          </span>
        </div>

        <div
          class="osp-row is-last"
          style={{
            display: 'flex',
            'flex-direction': 'column',
            gap: '10px',
            'align-items': 'stretch',
          }}
        >
          <div
            style={{
              display: 'flex',
              'align-items': 'center',
              'justify-content': 'space-between',
              gap: '12px',
            }}
          >
            <div class="osp-row-text">
              <div class="osp-row-label">
                Web Search (<code>web_search</code>)
              </div>
              <div class="osp-row-desc">
                Optional BYOK search tool; hidden from agents until configured. Keys are stored in
                OS keychain.
              </div>
            </div>
            <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
              <span class={`mcp-pill ${status()?.search.configured ? 'mcp-pill-success' : ''}`}>
                {status()?.search.configured ? 'Active' : 'Off'}
              </span>
              <select
                aria-label="Web search provider"
                class="osp-input"
                value={provider()}
                disabled={busy()}
                onChange={(e) => {
                  const next = WEB_SEARCH_PROVIDERS.find((p) => p.id === e.currentTarget.value)
                  dirty = true
                  setProvider(next?.id ?? 'none')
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

          <Show when={status()?.search.error}>
            {(errMsg) => (
              <div class="osp-row-desc" role="alert">
                {errMsg()}
              </div>
            )}
          </Show>

          <Show when={provider() !== 'none'}>
            <div style={{ display: 'flex', 'flex-direction': 'column', gap: '8px' }}>
              <Show when={provider() === 'searxng'}>
                <label style={{ display: 'flex', 'flex-direction': 'column', gap: '4px' }}>
                  <span class="osp-row-desc">SearXNG base URL</span>
                  <input
                    type="url"
                    class="osp-input"
                    aria-label="SearXNG base URL"
                    placeholder="http://localhost:8080"
                    value={searxngUrl()}
                    disabled={busy()}
                    onInput={(e) => {
                      dirty = true
                      setSearxngUrl(e.currentTarget.value)
                    }}
                  />
                </label>
              </Show>

              <label style={{ display: 'flex', 'flex-direction': 'column', gap: '4px' }}>
                <span class="osp-row-desc">
                  API key{selectedMeta().requiresApiKey ? ' (required)' : ' (optional)'}
                  <Show when={hasSavedKey()}>
                    {' · '}
                    <strong>Saved in OS keychain</strong>
                  </Show>
                </span>
                <input
                  type="password"
                  class="osp-input"
                  aria-label="Web search API key"
                  autocomplete="off"
                  placeholder={hasSavedKey() ? 'Leave blank to keep saved key' : 'Enter API key'}
                  value={apiKeyDraft()}
                  disabled={busy() || cipherUnavailable()}
                  onInput={(e) => {
                    dirty = true
                    setApiKeyDraft(e.currentTarget.value)
                  }}
                />
              </label>

              <Show when={cipherUnavailable()}>
                <div class="osp-row-desc" role="alert">
                  OS keychain encryption is unavailable on this machine; API keys cannot be saved or
                  decrypted.
                </div>
              </Show>
            </div>
          </Show>

          <div
            style={{
              display: 'flex',
              'align-items': 'center',
              gap: '8px',
              'justify-content': 'flex-end',
            }}
          >
            <Show when={feedback()}>
              {(msg) => (
                <span class="osp-row-desc" style={{ 'margin-right': 'auto' }} role="status">
                  {msg().text}
                </span>
              )}
            </Show>
            <Show when={canClear()}>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy()}
                onClick={() => void handleClear()}
              >
                Clear
              </Button>
            </Show>
            <Button size="sm" disabled={busy()} onClick={() => void handleSave()}>
              Save
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}
