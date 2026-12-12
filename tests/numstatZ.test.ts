import { describe, expect, it } from 'vitest'
import { parseNumstatZEntries } from '../electron/git/numstatZ'

describe('parseNumstatZEntries', () => {
  it('reads ordinary rows', () => {
    expect(parseNumstatZEntries('1\t2\tsrc/app.ts\0')).toEqual([
      { path: 'src/app.ts', from: null, added: 1, removed: 2 },
    ])
  })

  it('reads a rename row into old and new paths', () => {
    expect(parseNumstatZEntries('0\t0\t\0old.txt\0new.txt\0')).toEqual([
      { path: 'new.txt', from: 'old.txt', added: 0, removed: 0 },
    ])
  })

  it('keeps a path that itself contains an arrow or braces', () => {
    expect(parseNumstatZEntries('1\t0\tmod => me.txt\0')).toEqual([
      { path: 'mod => me.txt', from: null, added: 1, removed: 0 },
    ])
    expect(parseNumstatZEntries('0\t0\t\0br{ace}.txt\0br{ace2}.txt\0')).toEqual([
      { path: 'br{ace2}.txt', from: 'br{ace}.txt', added: 0, removed: 0 },
    ])
  })

  it('treats a binary row as zero lines', () => {
    expect(parseNumstatZEntries('-\t-\tpic.png\0')).toEqual([
      { path: 'pic.png', from: null, added: 0, removed: 0 },
    ])
    expect(parseNumstatZEntries('-\t-\t\0old.png\0new.png\0')).toEqual([
      { path: 'new.png', from: 'old.png', added: 0, removed: 0 },
    ])
  })

  it('skips empty tokens and malformed rows', () => {
    expect(parseNumstatZEntries('\0\0')).toEqual([])
    expect(parseNumstatZEntries('nonsense\0')).toEqual([])
    expect(parseNumstatZEntries('1\t2\t\0only-old\0')).toEqual([])
  })
})
