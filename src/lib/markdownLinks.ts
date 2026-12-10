/**
 * Pure syntactic post-processor for rendered markdown HTML.
 * Upgrades workspace file links/inline paths and GitHub PR/Issue links into
 * compact clickable pills before DOMPurify sanitization. Never touches <pre>
 * code blocks and never performs filesystem I/O.
 */

const GITHUB_ITEM_RE =
  /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:pull|issues)\/\d+(?:[/?#].*)?$/i

const KNOWN_FILE_EXT_RE =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|mdx|css|scss|less|html|htm|yml|yaml|toml|sh|bash|zsh|py|rb|rs|go|java|kt|swift|c|cc|cpp|h|hpp|sql|txt|xml|svg|lock|env|ini|cfg|conf|vue|svelte|astro|graphql|gql|prisma|dockerfile)$/i

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const LOCATION_SUFFIX_RE = /(?:#L\d+(?:-L?\d+)?|:\d+(?::\d+)?)$/i

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

/**
 * Validates and normalizes a relative workspace file path.
 * Returns null for absolute paths, URL schemes, traversal (`..`), or whitespace.
 */
function normalizeRelativeFilePath(raw: string, requireSlash: boolean): string | null {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes('\\')) return null
  if (SCHEME_RE.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('#')) return null

  const withoutSuffix = trimmed.replace(LOCATION_SUFFIX_RE, '')
  const normalized = withoutSuffix.replace(/^(?:\.\/)+/, '')
  if (!normalized || normalized.startsWith('/')) return null

  const segments = normalized.split('/')
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return null
  if (requireSlash && segments.length < 2) return null
  if (!KNOWN_FILE_EXT_RE.test(normalized)) return null

  return normalized
}

function addClassToAttrs(attrs: string, className: string): string {
  if (/\bclass="/i.test(attrs)) {
    return attrs.replace(/\bclass="([^"]*)"/i, (_m, existing: string) => {
      return `class="${existing} ${className}"`
    })
  }
  return `${attrs} class="${className}"`
}

export interface EnhanceMarkdownLinksOptions {
  /** Whether to convert workspace file references into clickable pills (default: true). */
  filePills?: boolean
}

function enhanceAnchorTags(segment: string, filePills: boolean): string {
  return segment.replace(
    /<a\b([^>]*?)\bhref="([^"]+)"([^>]*)>([\s\S]*?)<\/a>/gi,
    (full, before: string, rawHref: string, after: string, inner: string) => {
      const href = decodeBasicEntities(rawHref).trim()
      if (GITHUB_ITEM_RE.test(href)) {
        const mergedAttrs = addClassToAttrs(
          `${before}href="${rawHref}"${after}`,
          'md-pill md-pill--github'
        )
        return `<a${mergedAttrs} data-external-url="${escapeAttr(href)}">${inner}</a>`
      }

      if (!filePills) return full

      const relPath = normalizeRelativeFilePath(href, false)
      if (relPath) {
        const mergedAttrs = addClassToAttrs(
          `${before}href="${rawHref}"${after}`,
          'md-pill md-pill--file'
        )
        return `<a${mergedAttrs} data-file-path="${escapeAttr(relPath)}">${inner}</a>`
      }

      return full
    }
  )
}

function enhanceInlineCodePaths(segment: string): string {
  // Split around <a>...</a> so inline <code> inside links is never double-wrapped.
  const parts = segment.split(/(<a\b[^>]*>[\s\S]*?<\/a>)/gi)
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part
      return part.replace(/<code>([^<\n]+?)<\/code>/g, (full, rawText: string) => {
        const decoded = decodeBasicEntities(rawText)
        const relPath = normalizeRelativeFilePath(decoded, true)
        if (!relPath) return full
        return `<button type="button" class="md-pill md-pill--file" data-file-path="${escapeAttr(relPath)}">${rawText}</button>`
      })
    })
    .join('')
}

/**
 * Enhances markdown HTML with clickable workspace file pills and GitHub PR/Issue pills.
 * Always call BEFORE `sanitizeMarkdownHtml()`.
 */
export function enhanceMarkdownLinks(html: string, options?: EnhanceMarkdownLinksOptions): string {
  const filePills = options?.filePills ?? true
  const parts = html.split(/(<pre\b[^>]*>[\s\S]*?<\/pre>)/gi)
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part
      const withAnchors = enhanceAnchorTags(part, filePills)
      return filePills ? enhanceInlineCodePaths(withAnchors) : withAnchors
    })
    .join('')
}
