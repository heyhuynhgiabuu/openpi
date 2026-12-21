import { describe, expect, it } from 'vitest'
import { MAX_QR_BYTES } from '../daemon/cli/qrSpecs'
import { encodeQrMatrix, renderQrTerminal } from '../daemon/cli/qrTerminal'

function hasFinderAt(modules: boolean[][], top: number, left: number): boolean {
  for (let dr = 0; dr < 7; dr += 1) {
    for (let dc = 0; dc < 7; dc += 1) {
      const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3))
      if (modules[top + dr]?.[left + dc] !== (dist !== 2)) return false
    }
  }
  return true
}

describe('daemon/cli QR encoder', () => {
  it('encodes origins into valid QR Model 2 matrices with finder patterns and version scaling', () => {
    const short = encodeQrMatrix('https://a.ts')
    expect(short.size).toBe(21)
    expect(hasFinderAt(short.modules, 0, 0)).toBe(true)
    expect(hasFinderAt(short.modules, 0, short.size - 7)).toBe(true)
    expect(hasFinderAt(short.modules, short.size - 7, 0)).toBe(true)

    const tailscale = encodeQrMatrix('https://admins-macbook-pro.taila980b7.ts.net')
    expect(tailscale.size).toBeGreaterThanOrEqual(29)
    expect(hasFinderAt(tailscale.modules, 0, 0)).toBe(true)
    expect(hasFinderAt(tailscale.modules, 0, tailscale.size - 7)).toBe(true)
    expect(hasFinderAt(tailscale.modules, tailscale.size - 7, 0)).toBe(true)

    // Deterministic output for identical input.
    expect(encodeQrMatrix('https://admins-macbook-pro.taila980b7.ts.net')).toEqual(tailscale)
  })

  it('rejects inputs exceeding MAX_QR_BYTES and renders half-block Unicode lines', () => {
    expect(() => encodeQrMatrix('a'.repeat(MAX_QR_BYTES + 1))).toThrow(RangeError)
    const rendered = renderQrTerminal(encodeQrMatrix('https://example.ts.net'), 2)
    const lines = rendered.split('\n')
    expect(lines.length).toBeGreaterThan(10)
    expect(rendered).toMatch(/[█▀▄]/)
    // Quiet zone top line contains no full dark blocks in outer border.
    expect(lines[0]).toMatch(/^  .*  $/)
  })
})
