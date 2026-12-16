/* oxlint-disable jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- pre-existing tool-card file chip pattern. */
import { type Component, createSignal, Show } from 'solid-js'
import { FileIcon } from '../../lib/fileIcons'
import { labelForTool } from '../../lib/sessionView'
import type { ToolCard } from '../../types/session'
import { localFileUrl } from '../../lib/localFileUrl'
import { extractFilePath, extractReadLineRange, isImagePath } from './toolCardHelpers'

type FileToolRowProps = {
  card: ToolCard
  shimmerActive?: boolean
  onFileClick?: (relativePath: string) => void
}

export const FileToolRow: Component<FileToolRowProps> = (props) => {
  const [open, setOpen] = createSignal(false)
  const filePath = () => extractFilePath(props.card) ?? props.card.toolName
  const basename = () => filePath().split('/').pop() ?? filePath()
  const lineRange = () => extractReadLineRange(props.card)
  const actionLabel = () =>
    props.card.toolName === 'read' ? 'Analyzed' : labelForTool(props.card.toolName)
  const isImage = () => isImagePath(filePath())
  const hasText = () => !isImage() && !!props.card.output?.trim()
  const hasExpandable = () => isImage() || hasText()

  return (
    <div class={`tool-row${props.card.isError ? ' is-error' : ''}`}>
      <button
        type="button"
        class={`tool-ran-header${props.shimmerActive === true ? ' tool-ran-streaming' : ''}`}
        onClick={() => hasExpandable() && setOpen((v) => !v)}
        style={{ cursor: hasExpandable() ? 'pointer' : 'default' }}
      >
        <span class="tool-ran-label">{actionLabel()}</span>
        <span class="tool-file-chip">
          <FileIcon name={basename()} size={13} />
          <span
            class="tool-file-path"
            onClick={(e) => {
              e.stopPropagation()
              props.onFileClick?.(filePath())
            }}
            title={filePath()}
          >
            {basename()}
          </span>
          <Show when={lineRange()}>
            {(range) => <span class="tool-file-range">{range()}</span>}
          </Show>
        </span>
        <Show when={hasExpandable() && !props.card.streaming}>
          <span class="tool-chevron" data-open={open()} aria-hidden="true">
            {open() ? '⌄' : '›'}
          </span>
        </Show>
      </button>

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
