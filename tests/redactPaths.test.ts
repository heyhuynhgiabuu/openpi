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

  it('ignores empty replacements and keeps non-string values', () => {
    const value = { n: 1, ok: true, none: null, list: [2, 'x'] }
    expect(redactPaths(value, [{ from: '', to: '$WORKSPACE' }], 'win32')).toEqual(value)
  })
})
