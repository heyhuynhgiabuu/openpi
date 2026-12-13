/**
 * elementSanitize.ts — trim a picked element's outer HTML for prompt context.
 * This is NOT an HTML sanitizer for rendering (the renderer escapes the payload
 * as text); it strips the highest-signal payloads — scripts, styles, inline
 * handlers, and data:/javascript: URLs — and bounds the size.
 */

const SCRIPT_RE = /<script\b[\s\S]*?(<\/script\s*>|$)/gi
const STYLE_RE = /<style\b[\s\S]*?(<\/style\s*>|$)/gi
const EVENT_ATTR_RE = /\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi
const URL_ATTR_RE =
  /(\s(?:href|src|action|formaction|poster|xlink:href)\s*=\s*)("([^"]*)"|'([^']*)'|[^\s>]+)/gi

export const PICKED_HTML_MAX = 8192

function dangerousUrl(value: string): boolean {
  // Defeat whitespace/entity obfuscation like "java&#x09;script:".
  const compact = value
    .replace(/[\s]+/g, '')
    .replace(/&#x?[0-9a-f]+;?/gi, '')
    .toLowerCase()
  return /^(javascript|data|vbscript):/.test(compact)
}

export function sanitizePickedHtml(html: string): string {
  let out = html.replace(SCRIPT_RE, '').replace(STYLE_RE, '')
  out = out.replace(EVENT_ATTR_RE, '')
  out = out.replace(URL_ATTR_RE, (match, prefix: string, _v, dq, sq, bare) => {
    const value = String(dq ?? sq ?? bare ?? '')
    return dangerousUrl(value) ? `${prefix}""` : match
  })
  out = out
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
  if (out.length > PICKED_HTML_MAX) {
    let cut = out.slice(0, PICKED_HTML_MAX)
    // Prefer not to cut mid-tag: drop a trailing partial '<...' if present.
    if (cut.lastIndexOf('<') > cut.lastIndexOf('>')) cut = cut.slice(0, cut.lastIndexOf('<'))
    out = `${cut.trimEnd()}\n…`
  }
  return out
}

const IDENT_RE = /^-?[_a-zA-Z][-_a-zA-Z0-9]*$/

/** `tag` + `#id` + up to 3 `.class` tokens; tokens that aren't CSS idents are skipped. */
export function buildElementSelector(tag: string, id: string | null, classes: string[]): string {
  let selector = tag
  if (id && IDENT_RE.test(id)) selector += `#${id}`
  for (const cls of classes) {
    if (selector.split('.').length > 3) break
    if (IDENT_RE.test(cls)) selector += `.${cls}`
  }
  return selector.slice(0, 512)
}
