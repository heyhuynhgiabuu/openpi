import { createSignal, createTrackedEffect, onSettled } from 'solid-js'
import { useColorScheme } from '../lib/colorScheme'
import { ensureHighlighter, highlightCode } from '../lib/shiki'
import { type EditorThemeId, isEditorThemeId } from './CodeMirrorEditor'

export const EDITOR_THEME_STORAGE_KEY = 'openpi:file-preview-editor-theme'

export function readStoredEditorTheme(): EditorThemeId {
  const stored = window.localStorage.getItem(EDITOR_THEME_STORAGE_KEY)
  return stored && isEditorThemeId(stored) ? stored : 'github'
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function SyntaxPreview(props: { name: string; contents: string }) {
  const [html, setHtml] = createSignal('')
  const colorScheme = useColorScheme()

  createTrackedEffect(() => {
    const name = props.name
    const contents = props.contents
    colorScheme()
    let cancelled = false

    setHtml(`<pre>${escapeHtml(contents)}</pre>`)

    void ensureHighlighter()
      .then(() => {
        if (!cancelled) setHtml(highlightCode(contents, name))
      })
      .catch(() => {
        if (!cancelled) setHtml(`<pre>${escapeHtml(contents)}</pre>`)
      })

    return () => {
      cancelled = true
    }
  })

  return <div class="fv-code-preview" innerHTML={html()} />
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'svg', 'avif'])
const MD_EXTS = new Set(['md', 'mdx', 'markdown'])

export function isImageFile(name: string): boolean {
  return IMAGE_EXTS.has(name.split('.').pop()?.toLowerCase() ?? '')
}

export function isMarkdownFile(name: string): boolean {
  return MD_EXTS.has(name.split('.').pop()?.toLowerCase() ?? '')
}

export function localFileUrl(absPath: string): string {
  return `localfile://${absPath
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/')}`
}

export function createScrollSync(opts: {
  getEditorEl: () => HTMLElement | undefined
  getPreviewEl: () => HTMLDivElement | undefined
}) {
  let syncing = false
  const sync = (from: HTMLElement | undefined, to: HTMLElement | undefined) => {
    if (!from || !to || syncing) return
    const max = from.scrollHeight - from.clientHeight
    if (max <= 0) return
    syncing = true
    to.scrollTop = (from.scrollTop / max) * (to.scrollHeight - to.clientHeight)
    requestAnimationFrame(() => {
      syncing = false
    })
  }
  return {
    syncEditorToPreview: () => sync(opts.getEditorEl(), opts.getPreviewEl()),
    syncPreviewToEditor: () => sync(opts.getPreviewEl(), opts.getEditorEl()),
  }
}

export interface FilePreviewHotkeyFind {
  findOpen: () => boolean
  openFindBar: (withReplace?: boolean) => void
  closeFindBar: () => void
  setFindCaseSensitive: (fn: (v: boolean) => boolean) => void
  setFindWholeWord: (fn: (v: boolean) => boolean) => void
  setFindRegex: (fn: (v: boolean) => boolean) => void
  setFindMatchIndex: (idx: number) => void
}

export function useFilePreviewHotkeys(opts: {
  getPaneRef: () => HTMLElement | undefined
  isBackground: () => boolean
  isReadOnly?: () => boolean
  find: FilePreviewHotkeyFind
  onSave: () => Promise<void>
  onClose: () => void
}): void {
  onSettled(() => {
    const handleFindShortcut = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'f' || !(event.metaKey || event.ctrlKey)) return
      const paneRef = opts.getPaneRef()
      const target = event.target
      const activeElement = document.activeElement
      const eventStartedInPane = target instanceof Node && paneRef?.contains(target)
      const focusInsidePane = activeElement instanceof Node && paneRef?.contains(activeElement)
      if (eventStartedInPane || focusInsidePane) {
        event.preventDefault()
        event.stopPropagation()
        opts.find.openFindBar()
      }
    }

    document.addEventListener('keydown', handleFindShortcut, true)
    return () => document.removeEventListener('keydown', handleFindShortcut, true)
  })

  createTrackedEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (opts.isBackground()) return
      if (e.key === 'Escape') {
        if (opts.find.findOpen()) {
          opts.find.closeFindBar()
          return
        }
        opts.onClose()
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void opts.onSave()
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        opts.find.openFindBar(!opts.isReadOnly?.())
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        if (e.altKey) opts.find.openFindBar(!opts.isReadOnly?.())
        else opts.find.openFindBar()
      }
      if (opts.find.findOpen() && e.altKey) {
        if (e.key.toLowerCase() === 'c') {
          e.preventDefault()
          opts.find.setFindCaseSensitive((v) => !v)
          opts.find.setFindMatchIndex(0)
        }
        if (e.key.toLowerCase() === 'w') {
          e.preventDefault()
          opts.find.setFindWholeWord((v) => !v)
          opts.find.setFindMatchIndex(0)
        }
        if (e.key.toLowerCase() === 'r') {
          e.preventDefault()
          opts.find.setFindRegex((v) => !v)
          opts.find.setFindMatchIndex(0)
        }
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })
}
