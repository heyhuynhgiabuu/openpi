/**
 * Pure HTML string helpers for MarkdownContent (code blocks and tables).
 */

import { LANG_MAP } from './shiki'

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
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
export function resolveLang(raw: string): string {
  if (!raw) return 'plaintext'
  const lower = raw.toLowerCase().trim()
  return LANG_MAP[lower] ?? lower
}

/**
 * Wrap shiki HTML output in a code block container with header.
 * Line numbers are injected into each <span class="line"> via regex.
 */
export function wrapCodeBlock(shikiHtml: string, rawLang: string): string {
  const display =
    rawLang && rawLang !== 'plaintext' && rawLang !== 'text'
      ? escapeHtml(rawLang.toLowerCase())
      : ''
  const foregroundOnlyHtml = stripCodeBlockBackgrounds(shikiHtml)
  let lineNum = 0
  const htmlWithLineNums = foregroundOnlyHtml.replace(
    /<span\s+class="([^"]*\bline\b[^"]*)"([^>]*)>/gi,
    (_match, classes: string, attrs: string) => {
      lineNum++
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
 * and stamp the .md-table class.
 */
export function wrapTables(html: string): string {
  return html
    .replace(/<table(\s[^>]*)?>/g, '<div class="md-table-wrap"><table class="md-table"$1>')
    .replace(/<\/table>/g, '</table></div>')
}
