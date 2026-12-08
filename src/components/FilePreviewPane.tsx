/**
 * FilePreviewPane — file content center pane with Agents-app-style top bar.
 *
 * Top bar (left → right):
 *   [file-icon]  [filename]  /  [parent-name]   |  [split-side] [preview] [maximize] [─] [×]
 *
 * Modes:
 *   - edit     → line-numbered editable textarea with per-line modified/added indicators
 *   - preview  → rendered markdown (for .md files) or shiki syntax highlight
 * Authority: file read via window.openpi.readFile() — Electron main validates path.
 * Images rendered via localfile:// — no readFile call.
 */

import type { EditorView } from '@codemirror/view'
import { createMemo, createSignal, createTrackedEffect, onCleanup } from 'solid-js'
import { useFilePreviewFind } from '../hooks/useFilePreviewFind'
import type { NewFileLineComment } from '../lib/fileLineComments'
import type { EditorThemeId } from './CodeMirrorEditor'
import type { ViewMode } from './FilePreviewBody'
import { FilePreviewBody } from './FilePreviewBody'
import { FilePreviewFindBar } from './FilePreviewFindBar'
import { FilePreviewToolbar } from './FilePreviewToolbar'
import {
  createScrollSync,
  EDITOR_THEME_STORAGE_KEY,
  isImageFile,
  isMarkdownFile,
  localFileUrl,
  readStoredEditorTheme,
  useFilePreviewHotkeys,
} from './filePreviewHelpers'

export { SyntaxPreview } from './filePreviewHelpers'

interface FilePreviewPaneProps {
  relativePath: string
  cwd: string
  workspaceName: string
  /** True while another overlay (e.g. file search) is active; suppresses focus/hotkeys. */
  background?: boolean
  /** When true, the find bar is opened immediately (e.g. from Cmd+F keybinding). */
  findOpen?: boolean
  /** Called after the find bar is opened so the parent can reset its trigger signal. */
  onFindOpened?: () => void
  onAddLineComment?: (comment: NewFileLineComment) => void
  onClose: () => void
}

export function FilePreviewPane(props: FilePreviewPaneProps) {
  const normalizedPath = createMemo(() => props.relativePath.replace(/\\/g, '/'))
  const pathParts = createMemo(() => normalizedPath().split('/'))
  const filename = createMemo(() => pathParts()[pathParts().length - 1] ?? props.relativePath)
  const isImage = createMemo(() => isImageFile(filename()))
  const isMarkdown = createMemo(() => isMarkdownFile(filename()))
  const absPath = createMemo(() =>
    props.relativePath.startsWith('/') ? props.relativePath : `${props.cwd}/${props.relativePath}`
  )
  const imgSrc = createMemo(() => localFileUrl(absPath()))

  const [content, setContent] = createSignal<string | null>(null)
  const [editBuffer, setEditBuffer] = createSignal('')
  const [loading, setLoading] = createSignal(!isImage())
  const [truncated, setTruncated] = createSignal(false)
  const [mode, setMode] = createSignal<ViewMode>('edit')
  const [saving, setSaving] = createSignal(false)
  const [saveStatus, setSaveStatus] = createSignal<'idle' | 'saved' | 'error'>('idle')

  const [formatOnSave, setFormatOnSave] = createSignal(false)
  const wordWrap = () => true
  const [vimMode, setVimMode] = createSignal(false)
  const [editorTheme, setEditorTheme] = createSignal<EditorThemeId>(readStoredEditorTheme())
  const [saveError, setSaveError] = createSignal<string | null>(null)

  createTrackedEffect(() => {
    window.localStorage.setItem(EDITOR_THEME_STORAGE_KEY, editorTheme())
  })
  const editorEl = (): HTMLElement | undefined => editorViewRef?.dom ?? undefined
  let paneRef: HTMLElement | undefined
  let previewScrollRef: HTMLDivElement | undefined
  let saveStatusTimer: ReturnType<typeof setTimeout> | undefined
  let editorViewRef: EditorView | undefined

  const { syncEditorToPreview, syncPreviewToEditor } = createScrollSync({
    getEditorEl: () => editorViewRef?.dom,
    getPreviewEl: () => previewScrollRef,
  })

  const find = useFilePreviewFind({
    getEditBuffer: editBuffer,
    setEditBuffer,
    editorViewRef: () => editorViewRef,
    getMode: mode,
    findOpen: () => props.findOpen ?? false,
    onFindOpened: props.onFindOpened,
  })

  const isDirty = createMemo(() => content() !== null && editBuffer() !== content())

  // Reset to edit mode (with live syntax highlighting) when switching to a different file
  createTrackedEffect(() => {
    void props.relativePath // track path changes
    if (!isImage()) setMode('edit')
  })

  createTrackedEffect(() => {
    const relPath = props.relativePath
    if (!relPath || isImage()) return // guard: never call readFile with empty path

    let cancelled = false
    setLoading(true)

    void window.openpi.readFile(relPath, props.cwd).then((result) => {
      if (cancelled) return
      if (result) {
        setContent(result.content)
        setEditBuffer(result.content)
        setTruncated(result.truncated)
      } else {
        setContent(null)
        setEditBuffer('')
      }
      setLoading(false)
    })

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
    if (isImage() || truncated() || content() === null || !isDirty() || saving()) return
    setSaving(true)
    setSaveStatus('idle')
    setSaveError(null)
    try {
      await window.openpi.writeFile(normalizedPath(), editBuffer(), props.cwd ?? undefined)
      setContent(editBuffer())

      // Auto-format after save if format-on-save is enabled
      if (formatOnSave()) {
        try {
          const formatted = await window.openpi.formatFile(normalizedPath())
          setEditBuffer(formatted)
          setContent(formatted)
        } catch {
          // format failure is non-fatal — file was already saved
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
    find,
    onSave: handleSave,
    onClose: () => props.onClose(),
  })

  onCleanup(() => {
    if (saveStatusTimer) clearTimeout(saveStatusTimer)
  })

  const toggleMode = () => {
    setMode((prev) => {
      if (prev === 'split') return 'preview'
      return prev === 'edit' ? 'preview' : 'edit'
    })
  }

  const toggleSplit = () => {
    setMode((prev) => (prev === 'split' ? 'edit' : 'split'))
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
          truncated={truncated()}
          isImage={isImage()}
          isMarkdown={isMarkdown()}
          isDirty={isDirty()}
          saveStatus={saveStatus()}
          formatOnSave={formatOnSave()}
          editorTheme={editorTheme()}
          vimMode={vimMode()}
          mode={mode()}
          saving={saving()}
          truncatedFile={truncated()}
          content={content()}
          loading={loading()}
          onFormatOnSaveToggle={() => setFormatOnSave((v) => !v)}
          onEditorThemeChange={(theme) => setEditorTheme(theme)}
          onVimModeToggle={() => setVimMode((v) => !v)}
          onOpenFind={() => find.openFindBar(false)}
          onSave={() => void handleSave()}
          onToggleSplit={toggleSplit}
          onToggleMode={toggleMode}
          onClose={props.onClose}
        />

        <FilePreviewFindBar
          findOpen={find.findOpen()}
          findQuery={find.findQuery()}
          findCaseSensitive={find.findCaseSensitive()}
          findWholeWord={find.findWholeWord()}
          findRegex={find.findRegex()}
          findReplaceOpen={find.findReplaceOpen()}
          replaceQuery={find.replaceQuery()}
          findInSelection={find.findInSelection()}
          findTotal={find.findTotal()}
          safeMatchIndex={find.safeMatchIndex()}
          findQueryIsInvalid={find.findQueryIsInvalid()}
          modeIsEdit={mode() === 'edit'}
          onInputRef={find.setFindInputRef}
          onReplaceInputRef={find.setReplaceInputRef}
          onFindQueryChange={find.setFindQuery}
          onFindMatchIndexReset={() => find.setFindMatchIndex(0)}
          onFindCaseSensitiveToggle={() => {
            find.setFindCaseSensitive((v) => !v)
            find.setFindMatchIndex(0)
          }}
          onFindWholeWordToggle={() => {
            find.setFindWholeWord((v) => !v)
            find.setFindMatchIndex(0)
          }}
          onFindRegexToggle={() => {
            find.setFindRegex((v) => !v)
            find.setFindMatchIndex(0)
          }}
          onFindReplaceOpenToggle={find.setFindReplaceOpen}
          onReplaceQueryChange={find.setReplaceQuery}
          onFindInSelectionToggle={() => {
            find.setFindInSelection((v) => !v)
            find.setFindMatchIndex(0)
          }}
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
          isImage={isImage()}
          imgSrc={imgSrc()}
          filename={filename()}
          loading={loading()}
          content={content()}
          mode={mode()}
          editBuffer={editBuffer()}
          isMarkdown={isMarkdown()}
          wordWrap={wordWrap()}
          vimMode={vimMode()}
          editorTheme={editorTheme()}
          findOpen={find.findOpen()}
          findQuery={find.findQuery()}
          findCaseSensitive={find.findCaseSensitive()}
          findWholeWord={find.findWholeWord()}
          findRegex={find.findRegex()}
          safeMatchIndex={find.safeMatchIndex()}
          previewScrollRef={previewScrollRef}
          onEditBufferChange={setEditBuffer}
          onSetMode={setMode}
          onSyncEditorToPreview={syncEditorToPreview}
          onSyncPreviewToEditor={syncPreviewToEditor}
          onOpenFindBar={find.openFindBar}
          onEditorViewInit={(v) => {
            editorViewRef = v
          }}
        />
      </div>
    </section>
  )
}
