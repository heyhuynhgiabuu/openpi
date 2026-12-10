/** FilePreviewPane — Preview-first file reader with lazy CM6 Raw/Edit mode. */
import { createMemo, createSignal, createTrackedEffect, onCleanup } from 'solid-js'
import { type FindEditorHandle, useFilePreviewFind } from '../hooks/useFilePreviewFind'
import type { NewFileLineComment } from '../lib/fileLineComments'
import { isRemoteWorkspaceKey } from '../lib/workspaceLocation'
import type { ViewMode } from './FilePreviewBody'
import { FilePreviewBody } from './FilePreviewBody'
import { FilePreviewFindBar } from './FilePreviewFindBar'
import { FilePreviewToolbar } from './FilePreviewToolbar'
import {
  createScrollSync,
  isImageFile,
  isMarkdownFile,
  localFileUrl,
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
  onClose: () => void
}

export function FilePreviewPane(props: FilePreviewPaneProps) {
  const normalizedPath = createMemo(() => props.relativePath.replace(/\\/g, '/'))
  const pathParts = createMemo(() => normalizedPath().split('/'))
  const filename = createMemo(() => pathParts()[pathParts().length - 1] ?? props.relativePath)
  const readOnly = createMemo(() => isRemoteWorkspaceKey(props.cwd))
  const isImage = createMemo(() => isImageFile(filename()))
  const isMarkdown = createMemo(() => isMarkdownFile(filename()))
  const absPath = createMemo(() =>
    props.relativePath.startsWith('/') ? props.relativePath : `${props.cwd}/${props.relativePath}`
  )
  const imgSrc = createMemo(() => localFileUrl(absPath()))

  const [content, setContent] = createSignal<string | null>(null)
  const [editBuffer, setEditBuffer] = createSignal('')
  const [loading, setLoading] = createSignal(false)
  const [truncated, setTruncated] = createSignal(false)
  const [mode, setMode] = createSignal<ViewMode>('preview')
  const [saving, setSaving] = createSignal(false)
  const [saveStatus, setSaveStatus] = createSignal<'idle' | 'saved' | 'error'>('idle')
  const [formatOnSave, setFormatOnSave] = createSignal(false)
  const [saveError, setSaveError] = createSignal<string | null>(null)
  const wordWrap = () => true

  let paneRef: HTMLElement | undefined
  let previewScrollRef: HTMLDivElement | undefined
  let saveStatusTimer: ReturnType<typeof setTimeout> | undefined
  let editorHandleRef: FindEditorHandle | undefined
  const editorEl = (): HTMLElement | undefined => editorHandleRef?.getDom()

  const { syncEditorToPreview, syncPreviewToEditor } = createScrollSync({
    getEditorEl: editorEl,
    getPreviewEl: () => previewScrollRef,
  })

  const find = useFilePreviewFind({
    getEditBuffer: editBuffer,
    setEditBuffer,
    editorHandle: () => editorHandleRef,
    getMode: mode,
    findOpen: () => props.findOpen ?? false,
    onFindOpened: props.onFindOpened,
    onOpenFindInPreview: () => {
      if (isMarkdown()) setMode('edit')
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
    if (!props.background && mode() === 'edit' && !loading() && editorEl()) {
      setTimeout(() => editorEl()?.focus(), 30)
    }
  })

  const handleSave = async () => {
    if (readOnly() || isImage() || truncated() || content() === null || !isDirty() || saving()) {
      return
    }
    setSaving(true)
    setSaveStatus('idle')
    setSaveError(null)
    try {
      await window.openpi.writeFile(normalizedPath(), editBuffer(), props.cwd ?? undefined)
      setContent(editBuffer())

      if (formatOnSave()) {
        try {
          const formatted = await window.openpi.formatFile(normalizedPath())
          setEditBuffer(formatted)
          setContent(formatted)
        } catch {
          // Format failure is non-fatal — file was already saved.
        }
      }

      setSaveStatus('saved')
      if (saveStatusTimer) clearTimeout(saveStatusTimer)
      saveStatusTimer = setTimeout(() => setSaveStatus('idle'), 1400)
    } catch (err) {
      setSaveStatus('error')
      setSaveError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  useFilePreviewHotkeys({
    getPaneRef: () => paneRef,
    isBackground: () => Boolean(props.background),
    isReadOnly: readOnly,
    find,
    onSave: handleSave,
    onClose: () => props.onClose(),
  })

  onCleanup(() => {
    if (saveStatusTimer) clearTimeout(saveStatusTimer)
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
          isDirty={isDirty()}
          saveStatus={saveStatus()}
          formatOnSave={formatOnSave()}
          mode={mode()}
          saving={saving()}
          truncatedFile={truncated()}
          content={content()}
          loading={loading()}
          onFormatOnSaveToggle={() => setFormatOnSave((v) => !v)}
          onOpenFind={() => find.openFindBar(false)}
          onSave={() => void handleSave()}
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

        <FilePreviewBody
          saveError={saveError()}
          readOnly={readOnly()}
          isImage={isImage()}
          imgSrc={imgSrc()}
          relativePath={normalizedPath()}
          filename={filename()}
          loading={loading()}
          content={content()}
          mode={mode()}
          editBuffer={editBuffer()}
          isMarkdown={isMarkdown()}
          wordWrap={wordWrap()}
          findOpen={find.findOpen()}
          findQuery={find.findQuery()}
          findCaseSensitive={find.findCaseSensitive()}
          findWholeWord={find.findWholeWord()}
          findRegex={find.findRegex()}
          safeMatchIndex={find.safeMatchIndex()}
          searchHitLines={find.searchHitLines()}
          activeSearchLine={find.activeMatchLine()}
          previewScrollRef={previewScrollRef}
          onEditBufferChange={setEditBuffer}
          onSetMode={setMode}
          onSyncEditorToPreview={syncEditorToPreview}
          onSyncPreviewToEditor={syncPreviewToEditor}
          onOpenFindBar={(withReplace) => find.openFindBar(readOnly() ? false : withReplace)}
          onEditorHandleInit={(h) => {
            editorHandleRef = h
          }}
          onAddLineComment={props.onAddLineComment}
        />
      </div>
    </section>
  )
}
