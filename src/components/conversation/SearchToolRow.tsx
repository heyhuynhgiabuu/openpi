import { ChevronDown, ChevronRight, CircleAlert, Folder, Loader2, Search } from '@/lib/icons'
import { type Component, createMemo, createSignal, Show } from 'solid-js'
import type { ToolCard } from '../../types/session'
import { extractFilePath } from './toolCardHelpers'
import { ToolCopyButton } from './ToolCopyButton'
import { cleanErrorBody, extractErrorHint } from './webToolHelpers'

export interface SearchToolRowProps {
  card: ToolCard
  shimmerActive?: boolean
}

function readStr(obj: Record<string, unknown>, key: string): string {
  const val = obj[key]
  return typeof val === 'string' ? val.trim() : ''
}

function basename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  return normalized.split('/').pop() || filePath
}

export const SearchToolRow: Component<SearchToolRowProps> = (props) => {
  const [open, setOpen] = createSignal(false)
  const isList = () => props.card.toolName === 'ls' || props.card.toolName === 'list_dir'
  const isFind = () => props.card.toolName === 'find' || props.card.toolName === 'glob'
  const pattern = createMemo(
    () =>
      readStr(props.card.args, 'pattern') ||
      readStr(props.card.args, 'query') ||
      readStr(props.card.args, 'name')
  )
  const rawPath = createMemo(() => extractFilePath(props.card)?.trim() ?? '')
  const body = createMemo(() =>
    props.card.isError ? cleanErrorBody(props.card.output ?? '') : (props.card.output ?? '').trim()
  )
  const errorHint = createMemo(() =>
    props.card.isError ? extractErrorHint(props.card.output ?? '') : null
  )
  const canExpand = createMemo(() => !props.card.streaming && body().length > 0)
  const copyLabel = createMemo(() => (props.card.isError ? 'Copy error' : 'Copy'))

  const verb = () => {
    if (isList()) return props.card.streaming ? 'Listing' : 'Listed'
    if (isFind()) return props.card.streaming ? 'Finding' : 'Found'
    return props.card.streaming ? 'Searching' : 'Searched'
  }

  const subject = () => {
    if (isList()) return rawPath() ? basename(rawPath()) : '.'
    if (isFind()) return pattern() || (rawPath() ? basename(rawPath()) : 'files')
    return pattern() ? `"${pattern()}"` : rawPath() ? basename(rawPath()) : 'files'
  }

  const pathMeta = () => {
    if (isList() || !rawPath()) return ''
    if (!pattern()) return ''
    return basename(rawPath())
  }

  return (
    <div class={`tool-row search-tool-row${props.card.isError ? ' is-error' : ''}`}>
      <button
        type="button"
        class={`tool-ran-header${props.shimmerActive === true ? ' tool-ran-streaming' : ''}`}
        aria-expanded={canExpand() ? (open() ? 'true' : 'false') : undefined}
        title={rawPath() || pattern() || props.card.toolName}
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
                  when={isList()}
                  fallback={<Search size={13} class="tool-row-icon" aria-hidden="true" />}
                >
                  <Folder size={13} class="tool-row-icon" aria-hidden="true" />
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
        <Show when={pathMeta()}>
          {(meta) => <span class="tool-row-meta-inline">{meta()}</span>}
        </Show>
        <Show when={props.card.isError && !props.card.streaming}>
          <span class="tool-failed-pill">Failed</span>
          <Show when={errorHint()}>{(hint) => <span class="tool-error-hint">{hint()}</span>}</Show>
        </Show>
        <Show when={canExpand()}>
          <span class="tool-chevron" data-open={open() ? 'true' : 'false'} aria-hidden="true">
            <Show when={open()} fallback={<ChevronRight size={13} />}>
              <ChevronDown size={13} />
            </Show>
          </span>
        </Show>
      </button>

      <Show when={open() && canExpand()}>
        <div class="tool-output-connector">
          <div class={`tool-detail-card${props.card.isError ? ' is-error' : ''}`}>
            <div class="tool-detail-header">
              <span class="tool-detail-target">
                {rawPath() || pattern() || props.card.toolName}
              </span>
              <ToolCopyButton text={body()} label={copyLabel()} />
            </div>
            <pre class={`tool-detail-pre${props.card.isError ? ' is-error' : ''}`}>{body()}</pre>
          </div>
        </div>
      </Show>
    </div>
  )
}
