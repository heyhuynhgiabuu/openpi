import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import markedShiki from 'marked-shiki'
import { type Component, createTrackedEffect, createSignal, onCleanup, untrack } from 'solid-js'
import { useColorScheme } from '../../lib/colorScheme'
import { isLoopbackHttpUrl, requestOpenInBrowserTab } from '../../lib/localBrowserUrl'
import { enhanceMarkdownLinks } from '../../lib/markdownLinks'
import { activeShikiTheme, cachedCodeToHtml, ensureHighlighter, LANG_MAP } from '../../lib/shiki'

type Props = { text: string; streaming?: boolean; onFileClick?: (path: string) => void }

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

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

function stripCodeBlockBackgrounds(shikiHtml: string): string {
  return shikiHtml.replace(/(<pre\b[^>]*\sstyle=")([^"]*)(")/gi, (_match, open, style, close) => {
    const next = style
      .split(';')
      .map((decl: string) => decl.trim())
      .filter((decl: string) => decl && !/^background(?:-color)?\s*:/i.test(decl))
      .join('; ')
    return next ? `${open}${next}${close}` : open.slice(0, -8)
  })
}

/**
 * Resolve a fenced-code language alias to the shiki-registered id.
 * Shiki v3 handles js/ts natively but not py/sh/rb etc.
 */
function resolveLang(raw: string): string {
  if (!raw) return 'plaintext'
  const lower = raw.toLowerCase().trim()
  return LANG_MAP[lower] ?? lower
}

/**
 * Wrap shiki HTML output in a code block container with header.
 * Line numbers are injected into each <span class="line"> via regex.
 */
function wrapCodeBlock(shikiHtml: string, rawLang: string): string {
  const display =
    rawLang && rawLang !== 'plaintext' && rawLang !== 'text'
      ? escapeHtml(rawLang.toLowerCase())
      : ''
  const foregroundOnlyHtml = stripCodeBlockBackgrounds(shikiHtml)
  // Add line numbers to Shiki-generated <span class="line"> elements
  let lineNum = 0
  const htmlWithLineNums = foregroundOnlyHtml.replace(
    /<span\s+class="([^"]*\bline\b[^"]*)"([^>]*)>/gi,
    (_match, classes: string, attrs: string) => {
      lineNum++
      // Consume the full opening tag so the original trailing `>` is not left
      // behind as visible code text after the inserted line number.
      return `<span class="${classes}" data-ln="${lineNum}"${attrs}><span class="line-num">${lineNum}</span>`
    }
  )
  return [
    '<div class="code-block">',
    '<div class="code-block-header">',
    display
      ? `<span class="code-lang-badge">${display}</span>`
      : '<span class="code-lang-badge"></span>',
    '<button class="code-copy-btn" type="button" aria-label="Copy code">Copy</button>',
    '</div>',
    htmlWithLineNums,
    '</div>',
  ].join('')
}

/**
 * Wrap bare <table> elements in a scrollable .md-table-wrap container
 * and stamp the .md-table class. Marked generates bare tags so a simple
 * replace is sufficient and doesn't need a full renderer override.
 */
function wrapTables(html: string): string {
  return html
    .replace(/<table(\s[^>]*)?>/g, '<div class="md-table-wrap"><table class="md-table"$1>')
    .replace(/<\/table>/g, '</table></div>')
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
  // Timer lives on the component instance, not inside the effect closure,
  // so clearing works correctly across consecutive effect runs.
  let renderTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(renderTimer))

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
      class={`md-content${props.streaming ? ' is-streaming' : ''}`}
      innerHTML={html()}
      onClick={handleClick}
    />
  )
}
