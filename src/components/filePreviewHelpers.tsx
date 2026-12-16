import { createSignal, createTrackedEffect, onSettled } from 'solid-js'
import { useColorScheme } from '../lib/colorScheme'
import { OPEN_DIALOG_SELECTOR } from '../lib/overlayState'
import { isMacPlatform } from '../lib/shortcutFormat'
import { ensureHighlighter, highlightCode } from '../lib/shiki'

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
const HTML_EXTS = new Set(['html', 'htm'])

export function isImageFile(name: string): boolean {
  return IMAGE_EXTS.has(name.split('.').pop()?.toLowerCase() ?? '')
}

export function isMarkdownFile(name: string): boolean {
  return MD_EXTS.has(name.split('.').pop()?.toLowerCase() ?? '')
}

export function isHtmlFile(name: string): boolean {
  return HTML_EXTS.has(name.split('.').pop()?.toLowerCase() ?? '')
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
  // Cmd on macOS, Ctrl elsewhere: macOS Ctrl+F/Ctrl+S belong to text fields and the terminal.
  const primaryMod = (e: KeyboardEvent) => (isMacPlatform() ? e.metaKey : e.ctrlKey)
  // Escape belongs to this pane when it starts inside it, or when nothing has focus
  // (clicking preview text leaves focus on <body>); never when another control has it.
  const escapeTargetsPane = (e: KeyboardEvent) => {
    if (document.querySelector(OPEN_DIALOG_SELECTOR)) return false
    if (e.target === document.body || e.target === document.documentElement) return true
    const paneRef = opts.getPaneRef()
    return e.target instanceof Node && paneRef?.contains(e.target) === true
  }
  onSettled(() => {
    const handleFindShortcut = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'f' || !primaryMod(event)) return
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
        if (e.defaultPrevented || !escapeTargetsPane(e)) return
        if (opts.find.findOpen()) {
          opts.find.closeFindBar()
          return
        }
        opts.onClose()
        return
      }
      if (primaryMod(e) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void opts.onSave()
      }
      if (primaryMod(e) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        opts.find.openFindBar(!opts.isReadOnly?.())
      }
      if (primaryMod(e) && e.key.toLowerCase() === 'f') {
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
