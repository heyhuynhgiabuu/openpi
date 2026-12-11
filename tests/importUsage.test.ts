import { describe, expect, it } from 'vitest'
import { importedUsage } from '../electron/pi/durable/importUsage'

const zero = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

describe('importedUsage', () => {
  it('turns a missing or malformed usage into zero usage', () => {
    expect(importedUsage(undefined)).toEqual(zero)
    expect(importedUsage(null)).toEqual(zero)
    expect(importedUsage('nope')).toEqual(zero)
  })

  it('fills missing counters with zero and keeps the ones present', () => {
    expect(importedUsage({ input: 7, output: 3 })).toEqual({ ...zero, input: 7, output: 3 })
    expect(importedUsage({ input: 'x', output: 2, cost: 'free' })).toEqual({ ...zero, output: 2 })
  })

  it('keeps a complete usage, including provider-specific fields', () => {
    const full = {
      ...zero,
      input: 5,
      totalTokens: 5,
      reasoning: 1,
      cost: { ...zero.cost, total: 0.1 },
    }
    expect(importedUsage(full)).toEqual(full)
  })
})
