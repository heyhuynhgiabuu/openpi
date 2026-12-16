import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import markedShiki from 'marked-shiki'
import { type Component, createTrackedEffect, createSignal, onCleanup, untrack } from 'solid-js'
import { useColorScheme } from '../../lib/colorScheme'
import { isLoopbackHttpUrl, requestOpenInBrowserTab } from '../../lib/localBrowserUrl'
import { hydrateMarkdownFileIcons } from '../../lib/markdownFileIcons'
import { resolveLang, wrapCodeBlock, wrapTables } from '../../lib/markdownHtmlHelpers'
import { enhanceMarkdownLinks } from '../../lib/markdownLinks'
import { activeShikiTheme, cachedCodeToHtml, ensureHighlighter } from '../../lib/shiki'

type Props = { text: string; streaming?: boolean; onFileClick?: (path: string) => void }

export function sanitizeMarkdownHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ADD_TAGS: [
      'button',
      'input',
      'file_comment',
      'selected_code',
      'comment',
      'browser_element',
      'element_html',
    ],
    ADD_ATTR: [
      'class',
      'type',
      'checked',
      'disabled',
      'aria-label',
      'aria-pressed',
      'data-ln',
      'data-file-path',
      'data-external-url',
      'path',
      'line',
      'startline',
      'endline',
      'side',
    ],
  })
}

// Cache the parser promise so concurrent first-load callers share one Marked instance.
let _parserPromise: Promise<Marked> | null = null

function getHighlightedParser(): Promise<Marked> {
  if (_parserPromise) return _parserPromise

  _parserPromise = ensureHighlighter()
    .then((h) => {
      const parser = new Marked({ gfm: true })
      parser.use(
        markedShiki({
          highlight(code, rawLang) {
            const lang = resolveLang(rawLang)
            const theme = activeShikiTheme()
            // cachedCodeToHtml handles error fallbacks + the bounded LRU cache.
            return wrapCodeBlock(cachedCodeToHtml(code, lang, theme, h), rawLang)
          },
        })
      )
      return parser
    })
    .catch((err) => {
      // Reset so the next render attempt can retry.
      _parserPromise = null
      throw err
    })

  return _parserPromise
}

// Bounded cache of sanitized HTML for completed renders, keyed by `theme\x00text`.
const MD_CACHE_MAX = 150
const _mdCache = new Map<string, string>()

function mdCacheGet(text: string, theme: string, filePills: boolean): string | undefined {
  return _mdCache.get(`${theme}\x00${filePills ? '1' : '0'}\x00${text}`)
}

function mdCachePut(text: string, theme: string, filePills: boolean, html: string): void {
  const key = `${theme}\x00${filePills ? '1' : '0'}\x00${text}`
  if (_mdCache.size >= MD_CACHE_MAX) {
    const oldest = _mdCache.keys().next().value
    if (oldest !== undefined) _mdCache.delete(oldest)
  }
  _mdCache.set(key, html)
}

export const MarkdownContent: Component<Props> = (props) => {
  const [html, setHtml] = createSignal('')
  const colorScheme = useColorScheme()
  let containerRef: HTMLDivElement | undefined
  // Timer lives on the component instance, not inside the effect closure,
  // so clearing works correctly across consecutive effect runs.
  let renderTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(renderTimer))

  createTrackedEffect(() => {
    if (!html() || !containerRef) return
    return hydrateMarkdownFileIcons(containerRef)
  })

  createTrackedEffect(() => {
    const text = props.text
    const isStreaming = props.streaming
    const filePills = Boolean(props.onFileClick)
    // Track color scheme so live dark <-> light switches re-highlight code blocks.
    colorScheme()
    let cancelled = false

    // Fast path: completed render already cached (e.g. VList remount after scroll).
    // Bypasses both phases — no Phase-1 plain flash, no re-parse cost.
    if (!isStreaming) {
      const theme = activeShikiTheme()
      const cached = mdCacheGet(text, theme, filePills)
      if (cached !== undefined) {
        setHtml(cached)
        return
      }
    }

    // Phase 1: instant plain render — ONLY on first render (html is empty).
    // Skipping it on subsequent updates prevents the highlighted→plain→highlighted
    // flash that caused visible flicker on every streaming token.
    if (!untrack(html)) {
      void (async () => {
        const result = new Marked({ gfm: true }).parse(text)
        const h = result instanceof Promise ? await result : result
        if (!cancelled) {
          setHtml(sanitizeMarkdownHtml(enhanceMarkdownLinks(wrapTables(h), { filePills })))
        }
      })()
    }

    // Phase 2: highlighted render, debounced during streaming.
    // During active streaming we batch updates to ~60 ms intervals instead
    // of re-rendering on every character/token. The cached parser resolves
    // synchronously after the first load, so the 60 ms delay is the only
    // latency — no additional async wait piles on top of it.
    clearTimeout(renderTimer)
    renderTimer = setTimeout(
      () => {
        void getHighlightedParser()
          .then((parser) => parser.parse(text))
          .then((enhanced) => {
            if (!cancelled) {
              const finalHtml = sanitizeMarkdownHtml(
                enhanceMarkdownLinks(wrapTables(enhanced), { filePills })
              )
              setHtml(finalHtml)
              // Populate markdown cache only for completed (non-streaming) renders.
              // Theme is read at write-time: dark↔light switches invalidate naturally
              // (different key → cache miss → re-render with correct colours).
              if (!isStreaming) {
                mdCachePut(text, activeShikiTheme(), filePills, finalHtml)
              }
            }
          })
          .catch(() => {
            /* keep whatever is already shown */
          })
      },
      isStreaming ? 60 : 0
    )

    return () => {
      cancelled = true
    }
  })

  /**
   * Event delegation for the code-block copy button.
   */
  const handleClick = (e: MouseEvent) => {
    if (!(e.target instanceof Element)) return
    const target = e.target

    const fileEl = target.closest<HTMLElement>('[data-file-path]')
    if (fileEl) {
      e.preventDefault()
      const filePath = fileEl.getAttribute('data-file-path')
      if (filePath) props.onFileClick?.(filePath)
      return
    }

    const linkEl = target.closest<HTMLAnchorElement>('a[href]')
    if (linkEl) {
      const href = linkEl.getAttribute('data-external-url') ?? linkEl.getAttribute('href') ?? ''
      if (/^https?:\/\//i.test(href)) {
        e.preventDefault()
        if (isLoopbackHttpUrl(href) && requestOpenInBrowserTab(href)) return
        void window.openpi?.openExternal?.(href)
        return
      }
    }

    // ── Copy button ───────────────────────────────────────────────────
    const btn = target.closest<HTMLButtonElement>('.code-copy-btn')
    if (!btn) return

    const block = btn.closest('.code-block')
    const codeEl = block?.querySelector('code')
    if (!codeEl) return

    // Clone the code element and strip line-number spans before copying
    // so the clipboard contains only source code, not rendered line numbers.
    const clone = codeEl.cloneNode(true) as HTMLElement
    for (const ln of clone.querySelectorAll('.line-num')) ln.remove()
    const text = clone.textContent ?? ''
    void navigator.clipboard.writeText(text).then(() => {
      btn.textContent = 'Copied!'
      btn.classList.add('is-copied')
      setTimeout(() => {
        btn.textContent = 'Copy'
        btn.classList.remove('is-copied')
      }, 1800)
    })
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- event delegation for copy buttons injected via innerHTML; the <button> elements inside handle their own keyboard events.
    <div
      ref={containerRef}
      class={`md-content${props.streaming ? ' is-streaming' : ''}`}
      innerHTML={html()}
      onClick={handleClick}
    />
  )
}
