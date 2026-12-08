import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RUNTIME,
  RUNTIME_PREF_KEY,
  isDurableRuntimeEnabled,
  resolveRuntime,
} from '../electron/pi/runtimePreference'

/** Phase 8.3: durable is the default runtime; `sdk` remains an explicit opt-out. */

describe('runtime preference', () => {
  it('defaults to durable when nothing is stored', () => {
    expect(resolveRuntime(null)).toBe('durable')
    expect(resolveRuntime(undefined)).toBe('durable')
    expect(resolveRuntime('')).toBe('durable')
    expect(DEFAULT_RUNTIME).toBe('durable')
  })

  it('accepts explicit durable and sdk preferences', () => {
    expect(resolveRuntime('durable')).toBe('durable')
    expect(resolveRuntime('sdk')).toBe('sdk')
  })

  it('falls back to DEFAULT_RUNTIME for unknown values instead of guessing', () => {
    expect(resolveRuntime('Durable')).toBe('durable')
    expect(resolveRuntime('true')).toBe('durable')
    expect(resolveRuntime('{"runtime":"sdk"}')).toBe('durable')
  })

  it('uses a stable preference key', () => {
    expect(RUNTIME_PREF_KEY).toBe('agent.runtime')
  })

  it('requires both durable resolution and build support for the durable runtime', () => {
    expect(isDurableRuntimeEnabled({ stored: 'durable', durableAvailable: true })).toBe(true)
    expect(isDurableRuntimeEnabled({ stored: null, durableAvailable: true })).toBe(true)
    expect(isDurableRuntimeEnabled({ stored: 'durable', durableAvailable: false })).toBe(false)
    expect(isDurableRuntimeEnabled({ stored: null, durableAvailable: false })).toBe(false)
    expect(isDurableRuntimeEnabled({ stored: 'sdk', durableAvailable: true })).toBe(false)
  })
})
