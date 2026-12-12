import { describe, expect, it } from 'vitest'
import { durableSessionTitle } from '../electron/session/durableTitle'

describe('durableSessionTitle', () => {
  it('falls back to the first user message instead of staying "Untitled session"', () => {
    expect(durableSessionTitle(null, null, 'Fix the login redirect bug')).toBe(
      'Fix the login redirect bug'
    )
  })

  it('an explicit name wins over the first message', () => {
    expect(durableSessionTitle('Auth work', null, 'Fix the login redirect bug')).toBe('Auth work')
    expect(durableSessionTitle(null, 'Renamed', 'Fix the login redirect bug')).toBe('Renamed')
  })

  it('truncates a long first message like JSONL sessions do', () => {
    const title = durableSessionTitle(null, null, 'x'.repeat(200))
    expect(title.length).toBeLessThanOrEqual(71)
  })

  it('stays "Untitled session" with no name and no usable first message', () => {
    expect(durableSessionTitle(null, null, null)).toBe('Untitled session')
    expect(durableSessionTitle(null, null, '   ')).toBe('Untitled session')
  })
})
