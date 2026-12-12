import { describe, expect, it } from 'vitest'
import { type DurableTitleSources, durableSessionTitle } from '../electron/session/durableTitle'

const none: DurableTitleSources = {
  sessionName: null,
  activeName: null,
  storedTitle: null,
  firstUserText: null,
}

describe('durableSessionTitle', () => {
  it('falls back to the first user message instead of staying "Untitled session"', () => {
    expect(durableSessionTitle({ ...none, firstUserText: 'Fix the login redirect bug' })).toBe(
      'Fix the login redirect bug'
    )
  })

  it('an explicit name wins over the stored title and the first message', () => {
    const sources = { ...none, storedTitle: 'Old', firstUserText: 'Fix the login redirect bug' }
    expect(durableSessionTitle({ ...sources, sessionName: 'Auth work' })).toBe('Auth work')
    expect(durableSessionTitle({ ...sources, activeName: 'Renamed' })).toBe('Renamed')
  })

  it('keeps the stored title when compaction changes the first message in context', () => {
    expect(
      durableSessionTitle({
        ...none,
        storedTitle: 'Fix the login redirect bug',
        firstUserText: 'Now also update the docs',
      })
    ).toBe('Fix the login redirect bug')
  })

  it('replaces a stored "Untitled session" with the first message', () => {
    expect(
      durableSessionTitle({
        ...none,
        storedTitle: 'Untitled session',
        firstUserText: 'Fix the login redirect bug',
      })
    ).toBe('Fix the login redirect bug')
  })

  it('truncates a long first message like JSONL sessions do', () => {
    const title = durableSessionTitle({ ...none, firstUserText: 'x'.repeat(200) })
    expect(title.length).toBeLessThanOrEqual(71)
  })

  it('stays "Untitled session" with no name and no usable first message', () => {
    expect(durableSessionTitle(none)).toBe('Untitled session')
    expect(durableSessionTitle({ ...none, firstUserText: '   ' })).toBe('Untitled session')
  })
})
