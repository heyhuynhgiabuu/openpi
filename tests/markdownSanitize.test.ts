import { describe, expect, it } from 'vitest'
import { sanitizeMarkdownHtml } from '../src/components/conversation/MarkdownContent'
import { enhanceMarkdownLinks } from '../src/lib/markdownLinks'

describe('markdown sanitization & link pills', () => {
  it('preserves OpenPi review tags while removing executable markup', () => {
    const sanitized = sanitizeMarkdownHtml(
      '<file_comment path="src/app.ts" line="4">Review</file_comment>' +
        '<selected_code startline="1" endline="2">const value = 1</selected_code>' +
        '<img src="x" onerror="alert(1)"><script>alert(1)</script>'
    )

    expect(sanitized).toContain('<file_comment path="src/app.ts" line="4">Review</file_comment>')
    expect(sanitized).toContain(
      '<selected_code startline="1" endline="2">const value = 1</selected_code>'
    )
    expect(sanitized).not.toContain('onerror')
    expect(sanitized).not.toContain('<script')
  })

  it('upgrades GitHub PR/Issue links and workspace file references into pills', () => {
    const html = [
      '<p>See <a href="https://github.com/heyhuynhgiabuu/openpi/pull/174">#174</a>',
      'and <a href="https://github.com/heyhuynhgiabuu/openpi/issues/175">#175</a>.</p>',
      '<p>Updated <a href="./src/lib/ipc.ts#L10-L20">ipc.ts</a>',
      'and <code>src/components/CodePreview.tsx:42</code>.</p>',
    ].join(' ')

    const rendered = sanitizeMarkdownHtml(enhanceMarkdownLinks(html))

    expect(rendered).toContain('class="md-pill md-pill--github"')
    expect(rendered).toContain(
      'data-external-url="https://github.com/heyhuynhgiabuu/openpi/pull/174"'
    )
    expect(rendered).toContain(
      'data-external-url="https://github.com/heyhuynhgiabuu/openpi/issues/175"'
    )
    expect(rendered).toContain('class="md-pill md-pill--file"')
    expect(rendered).toContain('data-file-path="src/lib/ipc.ts"')
    expect(rendered).toContain(
      '<button type="button" class="md-pill md-pill--file" data-file-path="src/components/CodePreview.tsx">src/components/CodePreview.tsx:42</button>'
    )
  })

  it('never mutates <pre> code blocks or double-wraps <code> inside <a>', () => {
    const html =
      '<pre><code>src/lib/ipc.ts\nhttps://github.com/a/b/pull/1</code></pre>' +
      '<p><a href="src/app.ts"><code>src/app.ts</code></a></p>'

    const rendered = sanitizeMarkdownHtml(enhanceMarkdownLinks(html))

    expect(rendered).toContain(
      '<pre><code>src/lib/ipc.ts\nhttps://github.com/a/b/pull/1</code></pre>'
    )
    expect(rendered).not.toContain('<button')
    expect(rendered).toContain('data-file-path="src/app.ts"')
  })

  it('rejects path traversal, absolute paths, and javascript/XSS payloads', () => {
    const html =
      '<p><code>../etc/passwd</code> <code>src/../secret.ts</code> <code>/etc/hosts</code></p>' +
      '<p><a href="../secret.ts">bad</a> <a href="javascript:alert(1)" onerror="alert(2)">xss</a></p>'

    const rendered = sanitizeMarkdownHtml(enhanceMarkdownLinks(html))

    expect(rendered).not.toContain('data-file-path')
    expect(rendered).not.toContain('javascript:')
    expect(rendered).not.toContain('onerror')
  })

  it('skips file pills when filePills is disabled while preserving GitHub pills', () => {
    const html =
      '<p><a href="https://github.com/heyhuynhgiabuu/openpi/pull/176">#176</a> ' +
      '<a href="src/app.ts">app.ts</a> <code>src/lib/ipc.ts</code></p>'

    const rendered = sanitizeMarkdownHtml(enhanceMarkdownLinks(html, { filePills: false }))

    expect(rendered).toContain(
      'data-external-url="https://github.com/heyhuynhgiabuu/openpi/pull/176"'
    )
    expect(rendered).not.toContain('data-file-path')
    expect(rendered).not.toContain('<button')
  })
})
