import { Folder, Search } from '@/lib/icons'
import { type Component, createMemo, createSignal, Show } from 'solid-js'
import type { ToolCard } from '../../types/session'
import { extractFilePath } from './toolCardHelpers'
import { ToolCopyButton } from './ToolCopyButton'
import {
  fileBasename,
  readStrArg,
  ToolChevron,
  ToolFailedBadge,
  ToolRowStatusIcon,
} from './ToolRowPrimitives'
import { cleanErrorBody, extractErrorHint } from './webToolHelpers'

export interface SearchToolRowProps {
  card: ToolCard
  shimmerActive?: boolean
}

export const SearchToolRow: Component<SearchToolRowProps> = (props) => {
  const [open, setOpen] = createSignal(false)
  const isList = () => props.card.toolName === 'ls' || props.card.toolName === 'list_dir'
  const isFind = () => props.card.toolName === 'find' || props.card.toolName === 'glob'
  const pattern = createMemo(
    () =>
      readStrArg(props.card.args, 'pattern') ||
      readStrArg(props.card.args, 'query') ||
      readStrArg(props.card.args, 'name')
  )
  const rawPath = createMemo(() => extractFilePath(props.card)?.trim() ?? '')
  const body = createMemo(() =>
    props.card.isError ? cleanErrorBody(props.card.output ?? '') : (props.card.output ?? '').trim()
  )
  const errorHint = createMemo(() =>
    props.card.isError ? extractErrorHint(props.card.output ?? '') : null
  )
  const canExpand = createMemo(() => body().length > 0)
  const copyLabel = createMemo(() => (props.card.isError ? 'Copy error' : 'Copy'))

  const verb = () => {
    if (isList()) return props.card.streaming ? 'Listing' : 'Listed'
    if (isFind()) return props.card.streaming ? 'Finding' : 'Found'
    return props.card.streaming ? 'Searching' : 'Searched'
  }

  const subject = () => {
    if (isList()) return rawPath() ? fileBasename(rawPath()) : '.'
    if (isFind()) return pattern() || (rawPath() ? fileBasename(rawPath()) : 'files')
    return pattern() ? `"${pattern()}"` : rawPath() ? fileBasename(rawPath()) : 'files'
  }

  const pathMeta = () => {
    if (isList() || !rawPath()) return ''
    if (!pattern()) return ''
    return fileBasename(rawPath())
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
        <ToolRowStatusIcon
          isError={props.card.isError}
          streaming={props.card.streaming}
          fallback={
            <Show
              when={isList()}
              fallback={<Search size={13} class="tool-row-icon" aria-hidden="true" />}
            >
              <Folder size={13} class="tool-row-icon" aria-hidden="true" />
            </Show>
          }
        />
        <span class="tool-ran-label">{verb()}</span>
        <span class="tool-row-subject">{subject()}</span>
        <Show when={pathMeta()}>
          {(meta) => <span class="tool-row-meta-inline">{meta()}</span>}
        </Show>
        <ToolFailedBadge
          show={!!(props.card.isError && !props.card.streaming)}
          hint={errorHint()}
        />
        <Show when={canExpand()}>
          <ToolChevron open={open()} />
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
