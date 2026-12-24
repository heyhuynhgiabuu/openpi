import { describe, expect, it } from 'vitest'
import { isHtmlOrSvgTextPrefix, validateAttachmentContent } from '../daemon/attachmentMime'

describe('coca attachment prefix scanner (ReDoS-free and bypass-resistant)', () => {
  it('scans repeated XML processing instructions and HTML comments in linear time (<50ms)', () => {
    const pis = Buffer.from(`${'<?a?>'.repeat(40)}x`)
    const comments = Buffer.from(`${'<!--a-->'.repeat(40)}x`)
    const start = performance.now()
    expect(isHtmlOrSvgTextPrefix(pis)).toBe(false)
    expect(isHtmlOrSvgTextPrefix(comments)).toBe(false)
    expect(validateAttachmentContent('text/plain', pis)).toBe(true)
    expect(validateAttachmentContent('text/plain', comments)).toBe(true)
    expect(performance.now() - start).toBeLessThan(50)
  })

  it('blocks comment-before-PI, slash-delimited tags, DOCTYPE svg, and wide DOCTYPE whitespace', () => {
    for (const payload of [
      '<!-- c --><?xml version="1.0"?><svg></svg>',
      '<svg/onload=alert(1)>',
      '<html/lang=en>',
      '<?xml version="1.0"?><!DOCTYPE svg><svg></svg>',
      '\ufeff<!-- bom --><svg></svg>',
      `<!doctype${' '.repeat(25)}html>`,
      `<!doctype${' '.repeat(25)}svg>`,
    ]) {
      expect(isHtmlOrSvgTextPrefix(Buffer.from(payload)), payload).toBe(true)
      expect(validateAttachmentContent('text/plain', Buffer.from(payload)), payload).toBe(false)
    }
    for (const unclosed of ['<?unclosed', '<!--unclosed']) {
      expect(isHtmlOrSvgTextPrefix(Buffer.from(unclosed)), unclosed).toBe(false)
      expect(validateAttachmentContent('text/plain', Buffer.from(unclosed)), unclosed).toBe(true)
    }
  })
})
