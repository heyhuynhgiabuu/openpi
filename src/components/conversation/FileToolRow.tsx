import { ChevronDown, ChevronRight, CircleAlert, Loader2 } from '@/lib/icons'
import { type Component, createMemo, createSignal, Show } from 'solid-js'
import { FileIcon } from '../../lib/fileIcons'
import { localFileUrl } from '../../lib/localFileUrl'
import { labelForTool } from '../../lib/sessionView'
import type { ToolCard } from '../../types/session'
import { extractFilePath, extractReadLineRange, isImagePath } from './toolCardHelpers'
import { extractErrorHint } from './webToolHelpers'

type FileToolRowProps = {
  card: ToolCard
  shimmerActive?: boolean
  onFileClick?: (relativePath: string) => void
}

export const FileToolRow: Component<FileToolRowProps> = (props) => {
  const [open, setOpen] = createSignal(false)
  const filePath = () => extractFilePath(props.card) ?? props.card.toolName
  const basename = () => filePath().replace(/\\/g, '/').split('/').pop() ?? filePath()
  const lineRange = () => extractReadLineRange(props.card)
  const actionLabel = () =>
    props.card.toolName === 'read' ? 'Analyzed' : labelForTool(props.card.toolName)
  const isImage = () => isImagePath(filePath())
  const hasText = () => !isImage() && !!props.card.output?.trim()
  const hasExpandable = () => isImage() || hasText()
  const errorHint = createMemo(() =>
    props.card.isError ? extractErrorHint(props.card.output ?? '') : null
  )

  return (
    <div class={`tool-row${props.card.isError ? ' is-error' : ''}`}>
      <div class={`tool-ran-header${props.shimmerActive === true ? ' tool-ran-streaming' : ''}`}>
        <Show when={props.card.isError && !props.card.streaming}>
          <CircleAlert size={13} class="tool-row-icon is-error" aria-hidden="true" />
        </Show>
        <Show when={props.card.streaming}>
          <Loader2 size={13} class="tool-row-icon is-running" aria-hidden="true" />
        </Show>
        <span class="tool-ran-label">{actionLabel()}</span>
        <button
          type="button"
          class="tool-file-pill"
          title={filePath()}
          onClick={() => props.onFileClick?.(filePath())}
        >
          <FileIcon name={basename()} size={13} />
          <span class="tool-file-path">{basename()}</span>
          <Show when={lineRange()}>
            {(range) => <span class="tool-file-range">{range()}</span>}
          </Show>
        </button>
        <Show when={props.card.isError && !props.card.streaming}>
          <span class="tool-failed-pill">Failed</span>
          <Show when={errorHint()}>{(hint) => <span class="tool-error-hint">{hint()}</span>}</Show>
        </Show>
        <Show when={hasExpandable() && !props.card.streaming}>
          <button
            type="button"
            class="tool-expand-btn"
            aria-expanded={open() ? 'true' : 'false'}
            aria-label={open() ? 'Collapse output' : 'Expand output'}
            onClick={() => setOpen((v) => !v)}
          >
            <span class="tool-chevron" data-open={open()} aria-hidden="true">
              <Show when={open()} fallback={<ChevronRight size={13} />}>
                <ChevronDown size={13} />
              </Show>
            </span>
          </button>
        </Show>
      </div>

      <Show when={open() && isImage() && !props.card.streaming}>
        <div class="tool-output-connector">
          <div class="tool-image-preview">
            <img
              src={localFileUrl(filePath())}
              alt={basename()}
              class="tool-image-img"
              onError={(e) => {
                const previewEl = e.currentTarget.closest(
                  '.tool-image-preview'
                ) as HTMLElement | null
                if (previewEl) previewEl.style.display = 'none'
              }}
            />
          </div>
        </div>
      </Show>

      <Show when={open() && hasText()}>
        <div class="tool-output-connector">
          <div class={`tool-ran-output ${props.card.isError ? 'is-error' : ''}`}>
            <pre>{props.card.output}</pre>
          </div>
        </div>
      </Show>
    </div>
  )
}
