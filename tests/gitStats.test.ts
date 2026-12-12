import { describe, expect, it } from 'vitest'
import { gitChangeCount, gitStatsFromStatus } from '../src/lib/gitStats'

describe('gitStatsFromStatus / gitChangeCount', () => {
  it('counts an untracked file once', () => {
    const stats = gitStatsFromStatus({
      totalAdded: 0,
      totalRemoved: 0,
      files: [{ path: 'big.txt', status: '?' }],
    })
    expect(stats).toEqual({ added: 0, removed: 0, untracked: 1, changed: 1 })
    expect(gitChangeCount(stats)).toBe(1)
  })

  it('counts distinct paths, like the Git panel, even if a path repeats', () => {
    const stats = gitStatsFromStatus({
      totalAdded: 3,
      totalRemoved: 1,
      files: [
        { path: 'a.ts', status: 'M' },
        { path: 'a.ts', status: 'M' },
        { path: 'b.ts', status: 'A' },
        { path: 'new.md', status: '?' },
      ],
    })
    expect(stats.changed).toBe(3)
    expect(stats.untracked).toBe(1)
    expect(gitChangeCount(stats)).toBe(3)
  })

  it('hides the badge with nothing changed or no stats yet', () => {
    expect(
      gitChangeCount(gitStatsFromStatus({ totalAdded: 0, totalRemoved: 0, files: [] }))
    ).toBeNull()
    expect(gitChangeCount(null)).toBeNull()
    expect(gitChangeCount(undefined)).toBeNull()
  })
})
