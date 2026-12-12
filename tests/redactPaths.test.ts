import { describe, expect, it } from 'vitest'
import { redactPaths } from '../electron/services/redactPaths'

describe('redactPaths', () => {
  it('redacts Windows paths in any case and with either separator', () => {
    const bundle = {
      cwd: 'C:\\dev\\proj',
      files: ['c:\\DEV\\proj\\src\\a.ts', 'C:/dev/proj/README.md'],
      note: 'agent at C:\\Users\\Admin\\.pi\\agent, home C:\\Users\\Admin',
      'C:\\Users\\Admin\\x': 1,
    }

    const out = redactPaths(
      bundle,
      [
        { from: 'C:\\Users\\Admin\\.pi\\agent', to: '$PI_AGENT_DIR' },
        { from: 'C:\\dev\\proj', to: '$WORKSPACE' },
        { from: 'C:\\Users\\Admin', to: '~' },
      ],
      'win32'
    )

    expect(out).toEqual({
      cwd: '$WORKSPACE',
      files: ['$WORKSPACE\\src\\a.ts', '$WORKSPACE/README.md'],
      note: 'agent at $PI_AGENT_DIR, home ~',
      '~\\x': 1,
    })
    expect(JSON.stringify(out)).not.toMatch(/Admin|dev\\\\proj/i)
  })

  it('stays case-sensitive on posix and prefers the longest match', () => {
    const out = redactPaths(
      { a: '/Users/me/.pi/agent/x', b: '/users/me/y', c: '/Users/me', d: '/Users/mexico/z' },
      [
        { from: '/Users/me', to: '~' },
        { from: '/Users/me/.pi/agent', to: '$PI_AGENT_DIR' },
      ],
      'darwin'
    )

    expect(out).toEqual({ a: '$PI_AGENT_DIR/x', b: '/users/me/y', c: '~', d: '/Users/mexico/z' })
  })

  it('redacts a path that ends a sentence, but not a longer file name', () => {
    const posix = redactPaths(
      {
        stop: 'cwd is /Users/me.',
        ellipsis: 'in /Users/me...',
        comma: '(/Users/me), /Users/me; /Users/me:1',
        file: '/Users/me.txt and /Users/me.old/x',
      },
      [{ from: '/Users/me', to: '~' }],
      'darwin'
    )
    expect(posix).toEqual({
      stop: 'cwd is ~.',
      ellipsis: 'in ~...',
      comma: '(~), ~; ~:1',
      file: '/Users/me.txt and /Users/me.old/x',
    })

    const windows = redactPaths(
      { stop: 'home is C:\\Users\\Me.', named: 'C:\\Users\\a.b (x).' },
      [
        { from: 'C:\\Users\\Me', to: '~' },
        { from: 'C:\\Users\\a.b (x)\\', to: '$WORKSPACE' },
      ],
      'win32'
    )
    expect(windows).toEqual({ stop: 'home is ~.', named: '$WORKSPACE.' })
  })

  it('leaves a longer directory name alone, whatever character continues it', () => {
    const out = redactPaths(
      {
        accent: '/tmp/projecté/file',
        at: '/tmp/project@old/file',
        dash: '/tmp/project-old/file',
        paren: '$WORKSPACE(1)/file',
        real: '/tmp/project/file "/tmp/project" [/tmp/project]',
      },
      [{ from: '/tmp/project', to: '$WORKSPACE' }],
      'darwin'
    )
    expect(out).toEqual({
      accent: '/tmp/projecté/file',
      at: '/tmp/project@old/file',
      dash: '/tmp/project-old/file',
      paren: '$WORKSPACE(1)/file',
      real: '$WORKSPACE/file "$WORKSPACE" [$WORKSPACE]',
    })
  })

  it('redacts a path followed by punctuation, a URL tail or a truncation ellipsis', () => {
    const tails = [
      '',
      '.',
      '...',
      '?x=1',
      '#frag',
      '|x',
      '&x',
      '=x',
      '!',
      '*',
      '+',
      '<',
      '(',
      '[0]',
      '{',
      '%',
      '~',
      '$',
      '^',
      '…',
      '”',
      '’',
      '»',
      '。',
      '）',
      '%2F',
      '%20',
      ':1:2',
      ',',
      ';',
      ':',
      ')',
      ']',
      '}',
      '>',
      '"',
      "'",
      '`',
      '\n',
      '\r\n',
      '\t',
      '/x',
      '\\x',
    ]
    for (const tail of tails) {
      const out = redactPaths(`in /Users/me${tail}`, [{ from: '/Users/me', to: '~' }], 'darwin')
      expect(out, `tail ${JSON.stringify(tail)}`).toBe(`in ~${tail}`)
    }
  })

  it('still leaves a sibling name alone, with or without an accent', () => {
    for (const sibling of ['mexico', 'mé', 'mée', 'me@old', 'me-x', 'me_x', 'me.txt', 'me.é']) {
      const out = redactPaths(`/Users/${sibling}/x`, [{ from: '/Users/me', to: '~' }], 'darwin')
      expect(out, sibling).toBe(`/Users/${sibling}/x`)
    }
  })

  it('never redacts a filesystem root, which would match everywhere', () => {
    const bundle = { generatedAt: '2026-12-12', path: '/a/b', win: 'C:\\x' }
    expect(redactPaths(bundle, [{ from: '/', to: '$WORKSPACE' }], 'darwin')).toEqual(bundle)
    expect(redactPaths(bundle, [{ from: 'C:\\', to: '$WORKSPACE' }], 'win32')).toEqual(bundle)
  })

  it('ignores empty replacements and keeps non-string values', () => {
    const value = { n: 1, ok: true, none: null, list: [2, 'x'] }
    expect(redactPaths(value, [{ from: '', to: '$WORKSPACE' }], 'win32')).toEqual(value)
  })
})
