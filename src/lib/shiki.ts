/**
 * shiki.ts — shared syntax highlighter instance.
 *
 * Used by MarkdownContent and FilePreviewPane/LineNumberedEditor.
 * Exposes a synchronous `highlightCode` function that returns plain HTML
 * when the highlighter is ready (falls back to escaped text otherwise).
 *
 * Theme strategy: use embedded themes (github-dark-dimmed / github-light)
 * instead of css-variables — css-variables is NOT bundled in shiki v3 and
 * causes createHighlighter to reject, silently breaking all highlighting.
 */
import type { HighlighterCore } from 'shiki/core'
import { getActiveColorScheme } from './colorScheme'

type HighlighterInstance = HighlighterCore

let _highlighter: HighlighterInstance | null = null
// Do NOT cache rejected promises — reset to null so the next call retries.
let _highlighterPromise: Promise<HighlighterInstance> | null = null

export async function ensureHighlighter(): Promise<HighlighterInstance> {
  if (_highlighter) return _highlighter

  if (!_highlighterPromise) {
    _highlighterPromise = Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
      import('@shikijs/themes/github-dark-dimmed'),
      import('@shikijs/themes/github-light'),
      import('@shikijs/langs/typescript'),
      import('@shikijs/langs/javascript'),
      import('@shikijs/langs/tsx'),
      import('@shikijs/langs/jsx'),
      import('@shikijs/langs/css'),
      import('@shikijs/langs/scss'),
      import('@shikijs/langs/html'),
      import('@shikijs/langs/json'),
      import('@shikijs/langs/bash'),
      import('@shikijs/langs/python'),
      import('@shikijs/langs/rust'),
      import('@shikijs/langs/go'),
      import('@shikijs/langs/yaml'),
      import('@shikijs/langs/markdown'),
      import('@shikijs/langs/sql'),
      import('@shikijs/langs/toml'),
      import('@shikijs/langs/ruby'),
      import('@shikijs/langs/php'),
      import('@shikijs/langs/graphql'),
    ])
      .then(
        ([
          { createHighlighterCore },
          { createJavaScriptRegexEngine },
          githubDarkDimmed,
          githubLight,
          ...langModules
        ]) =>
          createHighlighterCore({
            // Use the JS regex engine — no WebAssembly needed, works under any CSP.
            engine: createJavaScriptRegexEngine(),
            themes: [githubDarkDimmed.default, githubLight.default],
            langs: langModules.map((m) => m.default),
          })
      )
      .then((h) => {
        _highlighter = h
        return h
      })
      .catch((err) => {
        // Reset so the next call can retry instead of caching the rejection.
        _highlighterPromise = null
        throw err
      })
  }

  return _highlighterPromise
}

/**
 * Map common fence-language aliases to the shiki-registered language id.
 * Shiki v3 resolves js/ts automatically but NOT py/sh/rb/etc.
 * This map covers all the gaps.
 */
export const LANG_MAP: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  css: 'css',
  scss: 'scss',
  less: 'css',
  html: 'html',
  htm: 'html',
  json: 'json',
  jsonc: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  md: 'markdown',
  mdx: 'markdown',
  py: 'python',
  rs: 'rust',
  go: 'go',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  rb: 'ruby',
  php: 'php',
  sql: 'sql',
  graphql: 'graphql',
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Resolve extension → shiki language id */
export function extToLang(filename: string): string | null {
  const ext = filename.split('.').pop()?.toLowerCase() ?? ''
  return LANG_MAP[ext] ?? null
}

/**
 * Select the shiki theme that matches the current app color scheme.
 */
export function activeShikiTheme(): 'github-dark-dimmed' | 'github-light' {
  return getActiveColorScheme() === 'light' ? 'github-light' : 'github-dark-dimmed'
}

/**
 * Highlight `code` for the given `filename` extension.
 * Synchronous: returns a plain <pre> if the highlighter isn't ready yet.
 */
export function highlightCode(code: string, filename: string): string {
  const lang = extToLang(filename)
  if (!_highlighter || !lang) return `<pre>${escHtml(code)}</pre>`
  const theme = activeShikiTheme()
  return cachedCodeToHtml(code, lang, theme, _highlighter)
}

const SHIKI_LINE_RE = /<span class="line">([\s\S]*?)<\/span>(?=\n<span class="line">|\n?<\/code>)/g

/** Highlight `code` into an array of per-line HTML strings (1:1 with `code.split('\n')`). */
export function highlightCodeLines(code: string, filename: string): string[] {
  const rawLines = code.split('\n')
  const lang = extToLang(filename)
  if (!_highlighter || !lang) return rawLines.map(escHtml)
  const html = cachedCodeToHtml(code, lang, activeShikiTheme(), _highlighter)
  const extracted: string[] = []
  SHIKI_LINE_RE.lastIndex = 0
  let match = SHIKI_LINE_RE.exec(html)
  while (match !== null) {
    extracted.push(match[1] ?? '')
    match = SHIKI_LINE_RE.exec(html)
  }
  return extracted.length === rawLines.length ? extracted : rawLines.map(escHtml)
}

export function getHighlighter(): HighlighterInstance | null {
  return _highlighter
}

// ── Code-block highlight cache ────────────────────────────────────────────
// Bounded LRU Map shared across all MarkdownContent and FilePreviewPane
// instances. Key: `theme:lang:code` — correctness requires full code in key.
// Trade-off: O(n) Map key hash on first lookup, O(1) thereafter (V8 caches
// the hash on the string object). Far cheaper than re-running Shiki.
const CODE_CACHE_MAX = 400
const _codeCache = new Map<string, string>()

export function cachedCodeToHtml(
  code: string,
  lang: string,
  theme: string,
  h: HighlighterInstance
): string {
  const key = `${theme}\x00${lang}\x00${code}`
  const cached = _codeCache.get(key)
  if (cached !== undefined) return cached

  let result: string
  try {
    result = h.codeToHtml(code, { lang, theme })
  } catch {
    try {
      result = h.codeToHtml(code, { lang: 'plaintext', theme })
    } catch {
      result = `<pre>${escHtml(code)}</pre>`
    }
  }

  if (_codeCache.size >= CODE_CACHE_MAX) {
    // Evict the oldest entry (Map preserves insertion order).
    const oldest = _codeCache.keys().next().value
    if (oldest !== undefined) _codeCache.delete(oldest)
  }
  _codeCache.set(key, result)
  return result
}

/** Invalidate the code cache (e.g. on theme change). */
export function invalidateCodeCache(): void {
  _codeCache.clear()
}
