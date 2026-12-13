/** FilePreviewPane — Preview-first file reader with lazy CM6 Raw/Edit mode. */
import { createMemo, createSignal, createTrackedEffect } from 'solid-js'
import { type FindEditorHandle, useFilePreviewFind } from '../hooks/useFilePreviewFind'
import { useFilePreviewSave } from '../hooks/useFilePreviewSave'
import { useArtifactDoc } from '../hooks/useArtifactDocuments'
import type { FileLineComment, NewFileLineComment } from '../lib/fileLineComments'
import { localFileUrl } from '../lib/localFileUrl'
import { isRemoteWorkspaceKey } from '../lib/workspaceLocation'
import { ArtifactReviewBar } from './ArtifactReviewBar'
import type { ViewMode } from './FilePreviewBody'
import { FilePreviewBody } from './FilePreviewBody'
import { FilePreviewFindBar } from './FilePreviewFindBar'
import { FilePreviewToolbar } from './FilePreviewToolbar'
import {
  createScrollSync,
  isHtmlFile,
  isImageFile,
  isMarkdownFile,
  useFilePreviewHotkeys,
} from './filePreviewHelpers'

export { SyntaxPreview } from './filePreviewHelpers'

interface FilePreviewPaneProps {
  relativePath: string
  cwd: string
  workspaceName: string
  background?: boolean
  findOpen?: boolean
  onFindOpened?: () => void
  onAddLineComment?: (comment: NewFileLineComment) => void
  fileRailOpen?: boolean
  onToggleFileRail?: () => void
  onClose: () => void
  isStreaming?: boolean
  lineComments?: readonly FileLineComment[]
  /** Review bar: send prompt text through the composer pipeline (comments get prefixed). */
  onSendPrompt?: (text: string) => void
}

export function FilePreviewPane(props: FilePreviewPaneProps) {
  const normalizedPath = createMemo(() => props.relativePath.replace(/\\/g, '/'))
  const pathParts = createMemo(() => normalizedPath().split('/'))
  const filename = createMemo(() => pathParts()[pathParts().length - 1] ?? props.relativePath)
  const readOnly = createMemo(() => isRemoteWorkspaceKey(props.cwd))
  const isImage = createMemo(() => isImageFile(filename()))
  const isMarkdown = createMemo(() => isMarkdownFile(filename()))
  const isHtml = createMemo(() => isHtmlFile(filename()))
  const absPath = createMemo(() =>
    props.relativePath.startsWith('/') ? props.relativePath : `${props.cwd}/${props.relativePath}`
  )
  const imgSrc = createMemo(() => localFileUrl(absPath()))

  // `openpi:` plan/walkthrough docs force the raw preview (line-comment gutter) + review bar.
  const artifactDoc = useArtifactDoc(normalizedPath)
  const effectiveIsMarkdown = createMemo(() => isMarkdown() && !artifactDoc())

  const [content, setContent] = createSignal<string | null>(null)
  const [editBuffer, setEditBuffer] = createSignal('')
  const [loading, setLoading] = createSignal(false)
  const [truncated, setTruncated] = createSignal(false)
  const [mode, setMode] = createSignal<ViewMode>('preview')
  const wordWrap = () => true

  let paneRef: HTMLElement | undefined
  let previewScrollRef: HTMLDivElement | undefined
  // A signal: the editor mounts asynchronously, so anything that waits for the handle must
  // re-run when it arrives.
  const [editorHandle, setEditorHandle] = createSignal<FindEditorHandle>()
  const editorEl = (): HTMLElement | undefined => editorHandle()?.getScrollDom()
  // The scroll element is not focusable; the handle focuses the editor itself.
  const focusEditor = () => editorHandle()?.focus()

  const { syncEditorToPreview, syncPreviewToEditor } = createScrollSync({
    getEditorEl: editorEl,
    getPreviewEl: () => previewScrollRef,
  })

  const find = useFilePreviewFind({
    getEditBuffer: editBuffer,
    setEditBuffer,
    editorHandle,
    getMode: mode,
    findOpen: () => props.findOpen ?? false,
    onFindOpened: props.onFindOpened,
    onOpenFindInPreview: () => {
      if (isMarkdown() || isHtml()) setMode('edit')
    },
  })

  const isDirty = createMemo(() => content() !== null && editBuffer() !== content())
  const effectiveFindReplaceOpen = createMemo(() => (readOnly() ? false : find.findReplaceOpen()))
  const modeIsEdit = createMemo(() => mode() === 'edit' || mode() === 'split')

  createTrackedEffect(() => {
    void props.relativePath
    if (!isImage()) setMode('preview')
  })

  const applyReadResult = (result: { content: string; truncated: boolean } | null) => {
    setContent(result ? result.content : null)
    setEditBuffer(result ? result.content : '')
    if (result) setTruncated(result.truncated)
  }

  createTrackedEffect(() => {
    const relPath = props.relativePath
    if (!relPath || isImage()) return

    let cancelled = false
    setLoading(true)

    void window.openpi
      .readFile(relPath, props.cwd)
      .then((result) => {
        if (cancelled) return
        applyReadResult(result)
        setLoading(false)
      })
      .catch(() => {
        if (cancelled) return
        applyReadResult(null)
        setLoading(false)
      })

    return () => {
      cancelled = true
    }
  })

  let wasBackground = false
  createTrackedEffect(() => {
    const bg = Boolean(props.background)
    const becameActive = wasBackground && !bg
    wasBackground = bg
    if (!becameActive || isImage() || !props.relativePath || isDirty()) return
    let cancelled = false
    void window.openpi
      .readFile(props.relativePath, props.cwd)
      .then((result) => {
        if (!cancelled && !isDirty()) applyReadResult(result)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  })

  createTrackedEffect(() => {
    if (!props.background && mode() === 'edit' && !loading() && editorHandle()) {
      focusEditor()
    }
  })

  const save = useFilePreviewSave({
    cwd: () => props.cwd,
    normalizedPath,
    readOnly,
    isImage,
    truncated,
    isDirty,
    content,
    setContent,
    editBuffer,
    setEditBuffer,
  })

  useFilePreviewHotkeys({
    getPaneRef: () => paneRef,
    isBackground: () => Boolean(props.background),
    isReadOnly: readOnly,
    find,
    onSave: save.handleSave,
    onClose: () => props.onClose(),
  })

  const toggleSplit = () => {
    setMode((prev) => (prev === 'split' ? 'preview' : 'split'))
  }

  const toggleFindFlag = (setter: (fn: (v: boolean) => boolean) => void) => () => {
    setter((v) => !v)
    find.setFindMatchIndex(0)
  }

  return (
    <section
      ref={(el) => {
        paneRef = el
      }}
      class="file-preview-pane"
      aria-label={`File preview: ${filename()}`}
    >
      <div class="fv-modal fv-modal--embedded">
        <FilePreviewToolbar
          workspaceName={props.workspaceName}
          relativePath={normalizedPath()}
          filename={filename()}
          truncated={truncated()}
          readOnly={readOnly()}
          isImage={isImage()}
          isMarkdown={isMarkdown()}
          isHtml={isHtml()}
          isDirty={isDirty()}
          saveStatus={save.saveStatus()}
          formatOnSave={save.formatOnSave()}
          mode={mode()}
          saving={save.saving()}
          truncatedFile={truncated()}
          content={content()}
          loading={loading()}
          fileRailOpen={props.fileRailOpen}
          onToggleFileRail={props.onToggleFileRail}
          onFormatOnSaveToggle={() => save.setFormatOnSave((v) => !v)}
          onOpenFind={() => find.openFindBar(false)}
          onSave={() => void save.handleSave()}
          onSetMode={setMode}
          onToggleSplit={toggleSplit}
          onClose={props.onClose}
        />

        <FilePreviewFindBar
          readOnly={readOnly()}
          findOpen={find.findOpen()}
          findQuery={find.findQuery()}
          findCaseSensitive={find.findCaseSensitive()}
          findWholeWord={find.findWholeWord()}
          findRegex={find.findRegex()}
          findReplaceOpen={effectiveFindReplaceOpen()}
          replaceQuery={find.replaceQuery()}
          findInSelection={find.findInSelection()}
          findTotal={find.findTotal()}
          safeMatchIndex={find.safeMatchIndex()}
          findQueryIsInvalid={find.findQueryIsInvalid()}
          modeIsEdit={modeIsEdit()}
          onInputRef={find.setFindInputRef}
          onReplaceInputRef={find.setReplaceInputRef}
          onFindQueryChange={find.setFindQuery}
          onFindMatchIndexReset={() => find.setFindMatchIndex(0)}
          onFindCaseSensitiveToggle={toggleFindFlag(find.setFindCaseSensitive)}
          onFindWholeWordToggle={toggleFindFlag(find.setFindWholeWord)}
          onFindRegexToggle={toggleFindFlag(find.setFindRegex)}
          onFindReplaceOpenToggle={(open) => {
            if (!readOnly()) find.setFindReplaceOpen(open)
          }}
          onReplaceQueryChange={find.setReplaceQuery}
          onFindInSelectionToggle={toggleFindFlag(find.setFindInSelection)}
          onFindNext={find.findNext}
          onFindPrev={find.findPrev}
          onCloseFindBar={find.closeFindBar}
          onSelectAllMatches={find.selectAllMatches}
          onToggleInSelection={find.toggleInSelection}
          onReplaceNext={find.replaceNext}
          onReplaceAll={find.replaceAll}
        />

        <ArtifactReviewBar
          doc={artifactDoc()}
          isStreaming={Boolean(props.isStreaming)}
          hasComments={Boolean(props.lineComments?.some((c) => c.path === normalizedPath()))}
          onSendPrompt={props.onSendPrompt ?? (() => {})}
        />

        <FilePreviewBody
          saveError={save.saveError()}
          readOnly={readOnly()}
          isImage={isImage()}
          imgSrc={imgSrc()}
          relativePath={normalizedPath()}
          filename={filename()}
          loading={loading()}
          content={content()}
          mode={mode()}
          editBuffer={editBuffer()}
          isMarkdown={effectiveIsMarkdown()}
          isHtml={isHtml()}
          wordWrap={wordWrap()}
          findOpen={find.findOpen()}
          findQuery={find.findQuery()}
          findCaseSensitive={find.findCaseSensitive()}
          findWholeWord={find.findWholeWord()}
          findRegex={find.findRegex()}
          safeMatchIndex={find.safeMatchIndex()}
          searchHitLines={find.searchHitLines()}
          activeSearchLine={find.activeMatchLine()}
          previewScrollRef={(el) => {
            previewScrollRef = el
          }}
          onEditBufferChange={setEditBuffer}
          onSetMode={setMode}
          onSyncEditorToPreview={syncEditorToPreview}
          onSyncPreviewToEditor={syncPreviewToEditor}
          onOpenFindBar={(withReplace) => find.openFindBar(readOnly() ? false : withReplace)}
          onEditorHandleInit={setEditorHandle}
          onAddLineComment={props.onAddLineComment}
        />
      </div>
    </section>
  )
}
