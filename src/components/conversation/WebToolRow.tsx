import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  Globe,
  Loader2,
  Search,
} from '@/lib/icons'
import { type Component, createMemo, createSignal, For, Show } from 'solid-js'
import type { ToolCard } from '../../types/session'
import { ToolCopyButton } from './ToolCopyButton'
import {
  cleanErrorBody,
  extractErrorHint,
  formatWebUrl,
  parseWebSearchOutput,
  safeHttpUrl,
  stripUntrustedWebWrapper,
} from './webToolHelpers'

export interface WebToolRowProps {
  card: ToolCard
  shimmerActive?: boolean
}

function readStr(obj: Record<string, unknown>, key: string): string {
  const val = obj[key]
  return typeof val === 'string' ? val.trim() : ''
}

function openExternalSafely(raw: string | null): void {
  const parsed = safeHttpUrl(raw)
  if (!parsed) return
  void window.openpi?.openExternal?.(parsed.href)?.catch(() => undefined)
}

export const WebToolRow: Component<WebToolRowProps> = (props) => {
  const [open, setOpen] = createSignal(false)
  const isSearch = () => props.card.toolName === 'web_search'
  const query = createMemo(() => readStr(props.card.args, 'query'))
  const rawUrl = createMemo(() => readStr(props.card.args, 'url'))
  const urlInfo = createMemo(() => formatWebUrl(rawUrl()))
  const cleanedError = createMemo(() => cleanErrorBody(props.card.output ?? ''))
  const errorHint = createMemo(() =>
    props.card.isError ? extractErrorHint(props.card.output ?? '') : null
  )
  const unwrappedFetch = createMemo(() =>
    !isSearch() && !props.card.isError
      ? stripUntrustedWebWrapper(props.card.output ?? '')
      : { body: props.card.output ?? '', isExternal: false }
  )
  const parsedSearch = createMemo(() =>
    isSearch() && !props.card.isError
      ? parseWebSearchOutput(props.card.output ?? '')
      : { results: [], isExternal: false, noResults: false, rawBody: '' }
  )

  const displayBody = createMemo(() => {
    if (props.card.isError) return cleanedError()
    if (isSearch()) return parsedSearch().rawBody.trim()
    return unwrappedFetch().body.trim()
  })

  const canExpand = createMemo(() => {
    if (props.card.streaming) return false
    if (isSearch() && parsedSearch().results.length > 0) return true
    return displayBody().length > 0
  })

  const verb = () => {
    if (isSearch()) return props.card.streaming ? 'Searching' : 'Searched'
    return props.card.streaming ? 'Fetching' : 'Fetched'
  }

  const subject = () => {
    if (isSearch()) return query() ? `"${query()}"` : 'the web'
    return urlInfo().display || 'page'
  }

  const meta = createMemo(() => {
    if (props.card.streaming || props.card.isError) return ''
    if (isSearch()) {
      const parsed = parsedSearch()
      if (parsed.noResults) return 'No results'
      if (parsed.results.length > 0) {
        return `${parsed.results.length} ${parsed.results.length === 1 ? 'result' : 'results'}`
      }
      return ''
    }
    return unwrappedFetch().truncated ? 'truncated' : ''
  })

  const showOpenAction = () => !isSearch() && urlInfo().safeHref !== null
  const copyLabel = createMemo(() => (props.card.isError ? 'Copy error' : 'Copy'))

  return (
    <div class={`tool-row web-tool-row${props.card.isError ? ' is-error' : ''}`}>
      <div class={`tool-ran-header${props.shimmerActive === true ? ' tool-ran-streaming' : ''}`}>
        <button
          type="button"
          class="tool-row-trigger"
          aria-expanded={canExpand() ? (open() ? 'true' : 'false') : undefined}
          title={isSearch() ? query() || 'web_search' : urlInfo().fullUrl || 'web_fetch'}
          style={{ cursor: canExpand() ? 'pointer' : 'default' }}
          onClick={() => canExpand() && setOpen((v) => !v)}
        >
          <Show
            when={props.card.isError && !props.card.streaming}
            fallback={
              <Show
                when={props.card.streaming}
                fallback={
                  <Show
                    when={isSearch()}
                    fallback={<Globe size={13} class="tool-row-icon" aria-hidden="true" />}
                  >
                    <Search size={13} class="tool-row-icon" aria-hidden="true" />
                  </Show>
                }
              >
                <Loader2 size={13} class="tool-row-icon is-running" aria-hidden="true" />
              </Show>
            }
          >
            <CircleAlert size={13} class="tool-row-icon is-error" aria-hidden="true" />
          </Show>
          <span class="tool-ran-label">{verb()}</span>
          <span class="tool-row-subject">{subject()}</span>
          <Show when={meta()}>
            {(label) => <span class="tool-row-meta-inline">{label()}</span>}
          </Show>
          <Show when={props.card.isError && !props.card.streaming}>
            <span class="tool-failed-pill">Failed</span>
            <Show when={errorHint()}>
              {(hint) => <span class="tool-error-hint">{hint()}</span>}
            </Show>
          </Show>
          <Show when={canExpand()}>
            <span class="tool-chevron" data-open={open() ? 'true' : 'false'} aria-hidden="true">
              <Show when={open()} fallback={<ChevronRight size={13} />}>
                <ChevronDown size={13} />
              </Show>
            </span>
          </Show>
        </button>

        <Show when={showOpenAction()}>
          <button
            type="button"
            class="tool-row-action-btn"
            aria-label={`Open ${urlInfo().host} in browser`}
            title={`Open ${urlInfo().fullUrl}`}
            onClick={() => openExternalSafely(urlInfo().safeHref)}
          >
            <ExternalLink size={12} aria-hidden="true" />
          </button>
        </Show>
      </div>

      <Show when={open() && canExpand()}>
        <div class="tool-output-connector">
          <div class={`tool-detail-card${props.card.isError ? ' is-error' : ''}`}>
            <div class="tool-detail-header">
              <div class="tool-detail-meta">
                <Show
                  when={
                    !props.card.isError &&
                    (parsedSearch().isExternal || unwrappedFetch().isExternal)
                  }
                >
                  <span class="tool-source-badge">External</span>
                </Show>
                <span class="tool-detail-target">
                  {isSearch() ? (query() ? `"${query()}"` : 'Web search') : urlInfo().fullUrl}
                </span>
                <Show when={isSearch() && parsedSearch().results.length > 0 && !props.card.isError}>
                  <span class="tool-row-meta-inline">
                    {parsedSearch().results.length}{' '}
                    {parsedSearch().results.length === 1 ? 'result' : 'results'}
                  </span>
                </Show>
              </div>
              <ToolCopyButton text={displayBody()} label={copyLabel()} />
            </div>

            <Show
              when={isSearch() && !props.card.isError && parsedSearch().results.length > 0}
              fallback={
                <pre class={`tool-detail-pre${props.card.isError ? ' is-error' : ''}`}>
                  {displayBody()}
                </pre>
              }
            >
              <ol class="tool-search-results">
                <For each={parsedSearch().results}>
                  {(item) => (
                    <li class="tool-search-result-item">
                      <div class="tool-search-result-head">
                        <div class="tool-search-result-title-group">
                          <span class="tool-search-result-title">{item.title}</span>
                          <span class="tool-search-result-url" title={item.url}>
                            {item.displayUrl}
                          </span>
                        </div>
                        <button
                          type="button"
                          class="tool-search-open-btn"
                          aria-label={`Open ${item.title} in browser`}
                          title={`Open ${item.url}`}
                          onClick={() => openExternalSafely(item.url)}
                        >
                          <ExternalLink size={12} aria-hidden="true" />
                        </button>
                      </div>
                      <Show when={item.snippet}>
                        <p class="tool-search-result-snippet">{item.snippet}</p>
                      </Show>
                    </li>
                  )}
                </For>
              </ol>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  )
}
