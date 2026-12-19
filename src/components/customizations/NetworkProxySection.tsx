import { RefreshCw } from '@/lib/icons'
import { createSignal, For, onSettled, Show } from 'solid-js'
import type { NetworkProxyStatus } from '../../lib/ipc'

interface NetworkProxySectionProps {
  highlighted?: boolean
  onError: (message: string) => void
}

function modeLabel(mode: NetworkProxyStatus['mode']): string {
  switch (mode) {
    case 'fixed_servers':
      return 'Custom proxy'
    case 'direct':
      return 'Direct'
    case 'system':
      return 'System'
    default: {
      const exhaustive: never = mode
      return exhaustive
    }
  }
}

export function NetworkProxySection(props: NetworkProxySectionProps) {
  const [status, setStatus] = createSignal<NetworkProxyStatus | null>(null)
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal<string | null>(null)

  const load = async () => {
    const api = window.openpi as Partial<typeof window.openpi> | undefined
    if (!api?.getNetworkProxyStatus) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      setStatus(await api.getNetworkProxyStatus())
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      props.onError(msg)
    } finally {
      setLoading(false)
    }
  }

  onSettled(() => {
    void load()
  })

  return (
    <section
      class={`osp-section${props.highlighted ? ' is-search-highlight' : ''}`}
      data-setting-section="network-proxy"
    >
      <h2 class="osp-section-head">Network Proxy</h2>
      <div class="osp-card">
        <Show
          when={!loading() || status()}
          fallback={
            <div class="osp-row osp-row-last">
              <div class="osp-row-desc">Loading proxy status…</div>
            </div>
          }
        >
          <Show
            when={!error()}
            fallback={
              <div class="osp-row osp-row-last">
                <div class="osp-row-left">
                  <div class="osp-row-name">Unable to read proxy status</div>
                  <div class="osp-row-desc">{error()}</div>
                </div>
                <div class="osp-row-right">
                  <button type="button" class="osp-action-btn" onClick={() => void load()}>
                    Retry
                  </button>
                </div>
              </div>
            }
          >
            <Show
              when={status()}
              fallback={
                <div class="osp-row osp-row-last">
                  <div class="osp-row-desc">Network proxy status is unavailable in this build.</div>
                </div>
              }
            >
              {(info) => (
                <>
                  <div class="osp-row">
                    <div class="osp-row-left">
                      <div class="osp-row-name">
                        Proxy mode
                        <span
                          class={`osp-proxy-badge${info().mode === 'fixed_servers' ? ' is-custom' : ''}`}
                        >
                          {modeLabel(info().mode)}
                        </span>
                      </div>
                      <div class="osp-row-desc">
                        Configured via environment variables (<code>HTTP_PROXY</code>,{' '}
                        <code>HTTPS_PROXY</code>, <code>ALL_PROXY</code>, <code>NO_PROXY</code>).
                        Embedded proxy credentials are rejected at startup.
                      </div>
                    </div>
                    <div class="osp-row-right">
                      <button
                        type="button"
                        class="osp-action-btn"
                        aria-label="Refresh proxy status"
                        disabled={loading()}
                        onClick={() => void load()}
                      >
                        <RefreshCw size={12} /> Refresh
                      </button>
                    </div>
                  </div>

                  <Show when={info().proxyRules}>
                    {(rules) => (
                      <div class="osp-row">
                        <div class="osp-row-left">
                          <div class="osp-row-name">Proxy rules</div>
                          <div class="osp-row-desc">
                            <code class="osp-mono-val">{rules()}</code>
                          </div>
                        </div>
                      </div>
                    )}
                  </Show>

                  <Show when={info().proxyBypassRules}>
                    {(bypass) => (
                      <div class="osp-row">
                        <div class="osp-row-left">
                          <div class="osp-row-name">Bypass list</div>
                          <div class="osp-row-desc">
                            <code class="osp-mono-val">{bypass()}</code>
                          </div>
                        </div>
                      </div>
                    )}
                  </Show>

                  <Show when={info().envSources.length > 0}>
                    <div class="osp-row">
                      <div class="osp-row-left">
                        <div class="osp-row-name">Environment sources</div>
                        <div class="osp-chip-list">
                          <For each={info().envSources}>
                            {(source) => <span class="osp-pill-muted">{source}</span>}
                          </For>
                        </div>
                      </div>
                    </div>
                  </Show>

                  <Show when={info().warnings.length > 0}>
                    <div class="osp-row osp-row-last">
                      <div class="osp-row-left">
                        <div class="osp-row-name">Warnings</div>
                        <For each={info().warnings}>
                          {(warning) => <div class="osp-row-desc osp-warning-text">{warning}</div>}
                        </For>
                      </div>
                    </div>
                  </Show>
                </>
              )}
            </Show>
          </Show>
        </Show>
      </div>
    </section>
  )
}
