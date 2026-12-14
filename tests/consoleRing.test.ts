import { describe, expect, it, vi } from 'vitest'
import { createConsoleRing } from '../electron/services/browser/consoleRing'

const detail = (level: 'error' | 'warning' | 'info' | 'debug', message: string) => ({
  level,
  message,
  sourceId: 'http://x.test/app.js',
  lineNumber: 7,
})

describe('consoleRing', () => {
  it('keeps only errors and warnings; count() reports errors only', () => {
    const ring = createConsoleRing()
    ring.record(detail('info', 'ignore me'))
    ring.record(detail('debug', 'ignore me too'))
    ring.record(detail('warning', 'a warning'))
    ring.record(detail('error', 'an error'))
    ring.record(detail('error', 'another error'))
    expect(ring.count()).toBe(2)
    expect(ring.snapshot().map((e) => e.level)).toEqual(['error', 'error', 'warning'])
  })

  it('truncates text and location, caps at 50 entries', () => {
    const ring = createConsoleRing()
    for (let i = 0; i < 60; i++) ring.record(detail('error', `e${i}`))
    ring.record(detail('warning', 'x'.repeat(600)))
    const all = ring.snapshot(100)
    expect(all).toHaveLength(50)
    // Newest first — the 600-char warning is the most recent entry.
    expect(all[0]?.text).toHaveLength(500)
    // The oldest 11 entries were evicted.
    expect(all.some((e) => e.text === 'e9')).toBe(false)
  })

  it('snapshot() returns newest first and honors the limit', () => {
    const ring = createConsoleRing()
    for (let i = 0; i < 25; i++) ring.record(detail('error', `e${i}`))
    const newest = ring.snapshot(20)
    expect(newest).toHaveLength(20)
    expect(newest[0]?.text).toBe('e24')
    expect(newest[19]?.text).toBe('e5')
  })

  it('fires onChange per recorded entry', () => {
    const onChange = vi.fn()
    const ring = createConsoleRing({ onChange })
    ring.record(detail('info', 'nope'))
    expect(onChange).not.toHaveBeenCalled()
    ring.record(detail('error', 'yes'))
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})
