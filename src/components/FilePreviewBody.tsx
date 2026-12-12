import { X } from '@/lib/icons'
import { createMemo, lazy, Loading, Match, Show, Switch } from 'solid-js'
import type { FindEditorHandle } from '../hooks/useFilePreviewFind'
import { FileIcon } from '../lib/fileIcons'
import type { NewFileLineComment } from '../lib/fileLineComments'
import { CodePreview } from './CodePreview'
import { MarkdownContent } from './conversation/MarkdownContent'
import { HtmlPreview } from './HtmlPreview'

const CodeMirrorEditor = lazy(() =>
  import('./CodeMirrorEditor').then((m) => ({ default: m.CodeMirrorEditor }))
)

export type ViewMode = 'edit' | 'preview' | 'split'

export interface FilePreviewBodyProps {
  saveError: string | null
  readOnly?: boolean
  isImage: boolean
  imgSrc: string
  relativePath: string
  filename: string
  loading: boolean
  content: string | null
  mode: ViewMode
  editBuffer: string
  isMarkdown: boolean
  isHtml?: boolean
  wordWrap: boolean
  findOpen: boolean
  findQuery: string
  findCaseSensitive: boolean
  findWholeWord: boolean
  findRegex: boolean
  safeMatchIndex: number
  searchHitLines: Set<number>
  activeSearchLine: number | null
  /** Callback ref: a plain element prop would hand the parent `undefined`, never the node. */
  previewScrollRef: (el: HTMLDivElement) => void
  onEditBufferChange: (v: string) => void
  onSetMode: (mode: ViewMode) => void
  onSyncEditorToPreview: () => void
  onSyncPreviewToEditor: () => void
  onOpenFindBar: (withReplace?: boolean) => void
  onEditorHandleInit: (handle: FindEditorHandle | undefined) => void
  onAddLineComment?: (comment: NewFileLineComment) => void
}

export function FilePreviewBody(props: FilePreviewBodyProps) {
  const effectiveSearchQuery = createMemo(() => (props.findOpen ? props.findQuery : ''))
  const replaceRequestHandler = createMemo(() =>
    props.readOnly ? undefined : () => props.onOpenFindBar(true)
  )
  return (
    <div class="fv-body">
      <Show when={props.saveError}>
        <div class="fv-state-msg fv-state-msg--error">{props.saveError}</div>
      </Show>

      <Show when={props.isImage}>
        <div class="fv-image-body">
          <img src={props.imgSrc} alt={props.filename} class="fv-image" />
        </div>
      </Show>

      <Show when={!props.isImage && props.loading}>
        <div class="fv-state-msg">Loading…</div>
      </Show>

      <Show when={!props.isImage && !props.loading && props.content === null}>
        <div class="fv-state-msg fv-state-msg--error">
          Could not read file — it may be binary or outside the workspace.
        </div>
      </Show>

      <Show
        when={!props.isImage && !props.loading && props.content !== null && props.mode === 'edit'}
      >
        <Loading fallback={<div class="fv-state-msg">Loading editor…</div>}>
          <CodeMirrorEditor
            value={props.editBuffer}
            filename={props.filename}
            readOnly={props.readOnly}
            onChange={props.onEditBufferChange}
            onHandleInit={props.onEditorHandleInit}
            onExtraScroll={props.onSyncEditorToPreview}
            onFindRequest={() => props.onOpenFindBar()}
            onReplaceRequest={replaceRequestHandler()}
            wordWrap={props.wordWrap}
            searchQuery={effectiveSearchQuery()}
            searchCaseSensitive={props.findCaseSensitive}
            searchWholeWord={props.findWholeWord}
            searchRegex={props.findRegex}
            searchCurrentIndex={props.safeMatchIndex}
          />
        </Loading>
      </Show>

      <Show
        when={
          !props.isImage && !props.loading && props.content !== null && props.mode === 'preview'
        }
      >
        <Switch
          fallback={
            <CodePreview
              relativePath={props.relativePath}
              filename={props.filename}
              contents={props.editBuffer}
              searchHitLines={props.searchHitLines}
              activeSearchLine={props.activeSearchLine}
              onAddLineComment={props.onAddLineComment}
            />
          }
        >
          <Match when={props.isMarkdown}>
            <div class="fv-md-preview">
              <MarkdownContent text={props.editBuffer} />
            </div>
          </Match>
          <Match when={props.isHtml}>
            <HtmlPreview html={props.editBuffer} filename={props.filename} />
          </Match>
        </Switch>
      </Show>

      <Show
        when={!props.isImage && !props.loading && props.content !== null && props.mode === 'split'}
      >
        <div class="fv-split-wrap">
          <div class="fv-split-editor">
            <Loading fallback={<div class="fv-state-msg">Loading editor…</div>}>
              <CodeMirrorEditor
                value={props.editBuffer}
                filename={props.filename}
                readOnly={props.readOnly}
                onChange={props.onEditBufferChange}
                onHandleInit={props.onEditorHandleInit}
                onExtraScroll={props.onSyncEditorToPreview}
                onFindRequest={() => props.onOpenFindBar()}
                onReplaceRequest={replaceRequestHandler()}
                wordWrap={props.wordWrap}
                searchQuery={effectiveSearchQuery()}
                searchCaseSensitive={props.findCaseSensitive}
                searchWholeWord={props.findWholeWord}
                searchRegex={props.findRegex}
                searchCurrentIndex={props.safeMatchIndex}
              />
            </Loading>
          </div>

          <div class="fv-split-divider" />

          <div class="fv-split-preview">
            <div class="fv-split-preview-header">
              <FileIcon name={props.filename} size={13} />
              <span class="fv-split-preview-title">Preview {props.filename}</span>
              <button
                type="button"
                class="fv-tb-btn"
                title="Close preview"
                onClick={() => props.onSetMode('edit')}
              >
                <X size={12} strokeWidth={2} />
              </button>
            </div>

            <div
              ref={props.previewScrollRef}
              class={
                props.isHtml
                  ? 'fv-split-preview-content fv-split-preview-content--html'
                  : 'fv-split-preview-content'
              }
              onScroll={props.isHtml ? undefined : props.onSyncPreviewToEditor}
            >
              <Switch
                fallback={
                  <CodePreview
                    relativePath={props.relativePath}
                    filename={props.filename}
                    contents={props.editBuffer}
                    onAddLineComment={props.onAddLineComment}
                  />
                }
              >
                <Match when={props.isMarkdown}>
                  <div class="fv-md-preview">
                    <MarkdownContent text={props.editBuffer} />
                  </div>
                </Match>
                <Match when={props.isHtml}>
                  <HtmlPreview html={props.editBuffer} filename={props.filename} debounced />
                </Match>
              </Switch>
            </div>
          </div>
        </div>
      </Show>
    </div>
  )
}
