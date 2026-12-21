import { encodeQr } from './qrEncode'
import { atIndex, type QrMatrix } from './qrSpecs'

function linePenalty(modules: boolean[][], size: number, fixed: number, isRow: boolean): number {
  let score = 0
  let runColor = false
  let runLength = 0
  let windowBits = 0
  for (let i = 0; i < size; i += 1) {
    const dark = isRow
      ? atIndex(atIndex(modules, fixed, 'matrix row'), i, 'matrix cell')
      : atIndex(atIndex(modules, i, 'matrix row'), fixed, 'matrix cell')
    if (i === 0 || dark !== runColor) {
      if (runLength >= 5) score += 3 + (runLength - 5)
      runColor = dark
      runLength = 1
    } else {
      runLength += 1
    }
    windowBits = ((windowBits << 1) | (dark ? 1 : 0)) & 0x7ff
    if (i >= 10 && (windowBits === 0x05d || windowBits === 0x5d0)) score += 40
  }
  if (runLength >= 5) score += 3 + (runLength - 5)
  return score
}

export function qrPenaltyScore(modules: boolean[][]): number {
  const size = modules.length
  let score = 0
  for (let i = 0; i < size; i += 1) {
    score += linePenalty(modules, size, i, true)
    score += linePenalty(modules, size, i, false)
  }
  let dark = 0
  for (let r = 0; r < size; r += 1) {
    const row0 = atIndex(modules, r, 'matrix row')
    for (let c = 0; c < size; c += 1) {
      const cell = atIndex(row0, c, 'matrix cell')
      if (cell) dark += 1
      if (r < size - 1 && c < size - 1) {
        const row1 = atIndex(modules, r + 1, 'matrix row')
        if (
          atIndex(row0, c + 1, 'matrix cell') === cell &&
          atIndex(row1, c, 'matrix cell') === cell &&
          atIndex(row1, c + 1, 'matrix cell') === cell
        ) {
          score += 3
        }
      }
    }
  }
  const total = size * size
  score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10
  return score
}

export function encodeQrMatrix(text: string): QrMatrix {
  return encodeQr(text, qrPenaltyScore)
}

/** Renders a QR matrix into Unicode half-block lines for terminal output. */
export function renderQrTerminal(matrix: QrMatrix, quietZone = 2): string {
  const { size, modules } = matrix
  const total = size + quietZone * 2
  const darkAt = (r: number, c: number): boolean => {
    const mr = r - quietZone
    const mc = c - quietZone
    if (mr < 0 || mc < 0 || mr >= size || mc >= size) return false
    return atIndex(atIndex(modules, mr, 'matrix row'), mc, 'matrix cell')
  }
  const lines: string[] = []
  for (let r = 0; r < total; r += 2) {
    let line = ''
    for (let c = 0; c < total; c += 1) {
      const top = darkAt(r, c)
      const bottom = r + 1 < total ? darkAt(r + 1, c) : false
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' '
    }
    lines.push(line)
  }
  return lines.join('\n')
}
