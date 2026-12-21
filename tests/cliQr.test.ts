import { describe, expect, it } from 'vitest'
import { MAX_QR_BYTES, QR_VERSION_SPECS } from '../daemon/cli/qrSpecs'
import { encodeQrMatrix, renderQrTerminal } from '../daemon/cli/qrTerminal'
import { decodeQrMatrix } from './helpers/qrDecode'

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

    expect(encodeQrMatrix('https://admins-macbook-pro.taila980b7.ts.net')).toEqual(tailscale)
  })

  it('round-trips every version 1-10 capacity boundary, mixed-block versions, and UTF-8 through an independent decoder', () => {
    expect(decodeQrMatrix(encodeQrMatrix('https://admins-macbook-pro.taila980b7.ts.net'))).toBe(
      'https://admins-macbook-pro.taila980b7.ts.net'
    )
    expect(decodeQrMatrix(encodeQrMatrix('https://ví-dụ.ts.net'))).toBe('https://ví-dụ.ts.net')
    for (const spec of QR_VERSION_SPECS) {
      const text = 'x'.repeat(spec.byteCapacity)
      const matrix = encodeQrMatrix(text)
      expect(matrix.size).toBe(17 + 4 * spec.version)
      expect(decodeQrMatrix(matrix)).toBe(text)
    }
    // Check 1 byte past each boundary bumps to the next version (versions 1..9).
    for (let i = 0; i < QR_VERSION_SPECS.length - 1; i += 1) {
      const nextText = 'y'.repeat(QR_VERSION_SPECS[i].byteCapacity + 1)
      const matrix = encodeQrMatrix(nextText)
      expect(matrix.size).toBe(17 + 4 * QR_VERSION_SPECS[i + 1].version)
      expect(decodeQrMatrix(matrix)).toBe(nextText)
    }
  })

  it('rejects inputs exceeding MAX_QR_BYTES and renders half-block Unicode lines', () => {
    expect(() => encodeQrMatrix('a'.repeat(MAX_QR_BYTES + 1))).toThrow(RangeError)
    const rendered = renderQrTerminal(encodeQrMatrix('https://example.ts.net'), 4)
    const lines = rendered.split('\n')
    expect(lines.length).toBeGreaterThan(10)
    expect(rendered).toMatch(/[█▀▄]/)
    expect(lines[0]).toMatch(/^    .*    $/)
  })
})
