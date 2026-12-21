import {
  QR_VERSION_SPECS,
  qrMaskCondition,
  type QrMatrix,
  type QrVersionSpec,
} from '../../daemon/cli/qrSpecs'

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x
    GF_EXP[i + 255] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function bchRemainder(shifted: number, poly: number, degree: number): number {
  let val = shifted
  for (let bit = 17; bit >= degree; bit -= 1) {
    if ((val >> bit) & 1) val ^= poly << (bit - degree)
  }
  return val
}

function isFunctionModule(size: number, spec: QrVersionSpec, r: number, c: number): boolean {
  if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 8) || (r >= size - 8 && c <= 8)) return true
  if (r === 6 || c === 6) return true
  for (const ar of spec.alignmentCenters) {
    for (const ac of spec.alignmentCenters) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 8) || (ar >= size - 8 && ac <= 8)) {
        continue
      }
      if (Math.abs(r - ar) <= 2 && Math.abs(c - ac) <= 2) return true
    }
  }
  if (spec.version >= 7) {
    if (
      (r <= 5 && c >= size - 11 && c <= size - 9) ||
      (c <= 5 && r >= size - 11 && r <= size - 9)
    ) {
      return true
    }
  }
  return false
}

function readFormatMask(modules: boolean[][], size: number): number {
  const bitsA = [
    modules[8][0],
    modules[8][1],
    modules[8][2],
    modules[8][3],
    modules[8][4],
    modules[8][5],
    modules[8][7],
    modules[8][8],
    modules[7][8],
    modules[5][8],
    modules[4][8],
    modules[3][8],
    modules[2][8],
    modules[1][8],
    modules[0][8],
  ]
  const bitsB = [
    modules[size - 1][8],
    modules[size - 2][8],
    modules[size - 3][8],
    modules[size - 4][8],
    modules[size - 5][8],
    modules[size - 6][8],
    modules[size - 7][8],
    modules[8][size - 8],
    modules[8][size - 7],
    modules[8][size - 6],
    modules[8][size - 5],
    modules[8][size - 4],
    modules[8][size - 3],
    modules[8][size - 2],
    modules[8][size - 1],
  ]
  const toWord = (bits: boolean[]) => bits.reduce((acc, b) => (acc << 1) | (b ? 1 : 0), 0)
  const wordA = toWord(bitsA)
  const wordB = toWord(bitsB)
  if (wordA !== wordB) throw new Error(`Format info mismatch: ${wordA} vs ${wordB}`)
  const unmasked = wordA ^ 0x5412
  if (bchRemainder(unmasked, 0x537, 10) !== 0) throw new Error('Format BCH check failed')
  // EC level M = 00 occupies top two bits (bits 14..13).
  if (unmasked >> 13 !== 0) throw new Error(`Unexpected EC level bits: ${unmasked >> 13}`)
  return (unmasked >> 10) & 0x7
}

function verifyVersionInfo(modules: boolean[][], spec: QrVersionSpec, size: number): void {
  if (spec.version < 7) return
  let wordA = 0
  let wordB = 0
  for (let i = 17; i >= 0; i -= 1) {
    const a = Math.floor(i / 3)
    const b = i % 3
    wordA = (wordA << 1) | (modules[a][size - 11 + b] ? 1 : 0)
    wordB = (wordB << 1) | (modules[size - 11 + b][a] ? 1 : 0)
  }
  if (wordA !== wordB) throw new Error('Version info copies mismatch')
  if (wordA >> 12 !== spec.version) throw new Error(`Version info mismatch: ${wordA >> 12}`)
  if (bchRemainder(wordA, 0x1f25, 12) !== 0) throw new Error('Version BCH check failed')
}

function checkRsSyndromes(block: Uint8Array, ecCount: number): boolean {
  for (let i = 0; i < ecCount; i += 1) {
    let val = 0
    const root = GF_EXP[i]
    for (const byte of block) {
      val = gfMul(val, root) ^ byte
    }
    if (val !== 0) return false
  }
  return true
}

/**
 * Independent ISO/IEC 18004 decoder for QR Model 2 (EC level M, Byte mode, versions 1–10).
 * Verifies format/version BCH, timing patterns, dark module, and RS syndrome === 0 for every block.
 */
export function decodeQrMatrix(matrix: QrMatrix): string {
  const { size, modules } = matrix
  const version = (size - 17) / 4
  const spec = QR_VERSION_SPECS.find((s) => s.version === version)
  if (!spec) throw new Error(`Unsupported QR size: ${size}`)
  if (!modules[4 * version + 9][8]) throw new Error('Fixed dark module missing')
  for (let i = 8; i < size - 8; i += 1) {
    if (modules[6][i] !== (i % 2 === 0) || modules[i][6] !== (i % 2 === 0)) {
      throw new Error(`Timing pattern mismatch at ${i}`)
    }
  }
  const mask = readFormatMask(modules, size)
  verifyVersionInfo(modules, spec, size)

  const bits: number[] = []
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx += 1) {
        const c = right - dx
        if (isFunctionModule(size, spec, r, c)) continue
        const raw = modules[r][c]
        bits.push((qrMaskCondition(mask, r, c) ? !raw : raw) ? 1 : 0)
      }
    }
    upward = !upward
  }

  const totalBlocks = spec.g1Blocks + spec.g2Blocks
  const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data
  const totalCodewords = totalData + totalBlocks * spec.ecPerBlock
  const stream = new Uint8Array(totalCodewords)
  for (let i = 0; i < totalCodewords; i += 1) {
    let byte = 0
    for (let b = 0; b < 8; b += 1) byte = (byte << 1) | bits[i * 8 + b]
    stream[i] = byte
  }

  const dataBlocks = Array.from(
    { length: totalBlocks },
    (_, idx) => new Uint8Array(idx < spec.g1Blocks ? spec.g1Data : spec.g2Data)
  )
  const ecBlocks = Array.from({ length: totalBlocks }, () => new Uint8Array(spec.ecPerBlock))
  const maxData = spec.g2Blocks > 0 ? spec.g2Data : spec.g1Data
  let pos = 0
  for (let col = 0; col < maxData; col += 1) {
    for (const block of dataBlocks) {
      if (col < block.length) {
        block[col] = stream[pos]
        pos += 1
      }
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col += 1) {
    for (const ec of ecBlocks) {
      ec[col] = stream[pos]
      pos += 1
    }
  }

  for (let i = 0; i < totalBlocks; i += 1) {
    const full = new Uint8Array(dataBlocks[i].length + ecBlocks[i].length)
    full.set(dataBlocks[i], 0)
    full.set(ecBlocks[i], dataBlocks[i].length)
    if (!checkRsSyndromes(full, spec.ecPerBlock)) {
      throw new Error(`Reed-Solomon syndrome failed for v${version} block ${i}`)
    }
  }

  const dataBits: number[] = []
  for (const block of dataBlocks) {
    for (const byte of block) {
      for (let b = 7; b >= 0; b -= 1) dataBits.push((byte >> b) & 1)
    }
  }
  const readBits = (offset: number, count: number) => {
    let val = 0
    for (let i = 0; i < count; i += 1) val = (val << 1) | dataBits[offset + i]
    return val
  }
  if (readBits(0, 4) !== 0b0100) throw new Error(`Expected byte mode 0100, got ${readBits(0, 4)}`)
  const countBits = version <= 9 ? 8 : 16
  const length = readBits(4, countBits)
  const payload = new Uint8Array(length)
  for (let i = 0; i < length; i += 1) {
    payload[i] = readBits(4 + countBits + i * 8, 8)
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(payload)
}
