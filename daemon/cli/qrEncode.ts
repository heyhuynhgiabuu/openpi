import {
  atIndex,
  MAX_QR_BYTES,
  QR_VERSION_SPECS,
  qrMaskCondition,
  type QrMatrix,
  type QrVersionSpec,
} from './qrSpecs'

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

const FORMAT_BCH_POLY = 0x537
const FORMAT_MASK = 0x5412
const VERSION_BCH_POLY = 0x1f25
const UTF8_ENCODER = new TextEncoder()

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return atIndex(GF_EXP, atIndex(GF_LOG, a, 'gf log') + atIndex(GF_LOG, b, 'gf log'), 'gf exp')
}

function rsGenerator(degree: number): Uint8Array {
  let gen = new Uint8Array([1])
  for (let i = 0; i < degree; i += 1) {
    const root = atIndex(GF_EXP, i, 'gf exp')
    const next = new Uint8Array(gen.length + 1)
    for (let j = 0; j < gen.length; j += 1) {
      const coeff = atIndex(gen, j, 'rs generator')
      next[j] = atIndex(next, j, 'rs next') ^ coeff
      next[j + 1] = atIndex(next, j + 1, 'rs next') ^ gfMul(coeff, root)
    }
    gen = next
  }
  return gen
}

function rsRemainder(data: Uint8Array, gen: Uint8Array): Uint8Array {
  const work = new Uint8Array(data.length + gen.length - 1)
  work.set(data)
  for (let i = 0; i < data.length; i += 1) {
    const factor = atIndex(work, i, 'rs work')
    if (factor === 0) continue
    for (let j = 0; j < gen.length; j += 1) {
      work[i + j] = atIndex(work, i + j, 'rs work') ^ gfMul(atIndex(gen, j, 'rs generator'), factor)
    }
  }
  return work.subarray(data.length)
}

function pushBits(out: number[], value: number, bitCount: number): void {
  for (let i = bitCount - 1; i >= 0; i -= 1) out.push((value >> i) & 1)
}

function encodeByteMode(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const totalDataBytes = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data
  const bits: number[] = []
  pushBits(bits, 0b0100, 4)
  pushBits(bits, bytes.length, spec.version <= 9 ? 8 : 16)
  for (const byte of bytes) pushBits(bits, byte, 8)
  pushBits(bits, 0, Math.min(4, totalDataBytes * 8 - bits.length))
  while (bits.length % 8 !== 0) bits.push(0)
  const codewords = new Uint8Array(totalDataBytes)
  const dataByteCount = bits.length / 8
  for (let i = 0; i < dataByteCount; i += 1) {
    let value = 0
    for (let bit = 0; bit < 8; bit += 1) value = (value << 1) | atIndex(bits, i * 8 + bit, 'bit')
    codewords[i] = value
  }
  for (let i = dataByteCount; i < totalDataBytes; i += 1) {
    codewords[i] = (i - dataByteCount) % 2 === 0 ? 0xec : 0x11
  }
  return codewords
}

function interleaveBlocks(dataCodewords: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const gen = rsGenerator(spec.ecPerBlock)
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (let i = 0; i < spec.g1Blocks; i += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.g1Data)
    dataBlocks.push(block)
    ecBlocks.push(rsRemainder(block, gen))
    offset += spec.g1Data
  }
  for (let i = 0; i < spec.g2Blocks; i += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.g2Data)
    dataBlocks.push(block)
    ecBlocks.push(rsRemainder(block, gen))
    offset += spec.g2Data
  }
  const maxDataLen = spec.g2Blocks > 0 ? spec.g2Data : spec.g1Data
  const result = new Uint8Array(dataCodewords.length + dataBlocks.length * spec.ecPerBlock)
  let pos = 0
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) {
        result[pos] = atIndex(block, i, 'data block')
        pos += 1
      }
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const ec of ecBlocks) {
      result[pos] = atIndex(ec, i, 'ec block')
      pos += 1
    }
  }
  return result
}

function createMatrix(size: number): boolean[][] {
  return Array.from({ length: size }, () => Array<boolean>(size).fill(false))
}

function setFn(
  modules: boolean[][],
  isFn: boolean[][],
  row: number,
  col: number,
  dark: boolean
): void {
  atIndex(modules, row, 'matrix row')[col] = dark
  atIndex(isFn, row, 'function row')[col] = true
}

function placeFinder(modules: boolean[][], isFn: boolean[][], top: number, left: number): void {
  const size = modules.length
  for (let dr = -1; dr <= 7; dr += 1) {
    const r = top + dr
    if (r < 0 || r >= size) continue
    for (let dc = -1; dc <= 7; dc += 1) {
      const c = left + dc
      if (c < 0 || c >= size) continue
      const inFinder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
      setFn(modules, isFn, r, c, inFinder && Math.max(Math.abs(dr - 3), Math.abs(dc - 3)) !== 2)
    }
  }
}

function bchRemainder(shifted: number, poly: number, degree: number): number {
  let val = shifted
  for (let bit = 17; bit >= degree; bit -= 1) {
    if ((val >> bit) & 1) val ^= poly << (bit - degree)
  }
  return val
}

function placeFunctionPatterns(modules: boolean[][], isFn: boolean[][], spec: QrVersionSpec): void {
  const size = modules.length
  placeFinder(modules, isFn, 0, 0)
  placeFinder(modules, isFn, 0, size - 7)
  placeFinder(modules, isFn, size - 7, 0)
  for (let i = 8; i < size - 8; i += 1) {
    setFn(modules, isFn, 6, i, i % 2 === 0)
    setFn(modules, isFn, i, 6, i % 2 === 0)
  }
  for (const r of spec.alignmentCenters) {
    for (const c of spec.alignmentCenters) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 8) || (r >= size - 8 && c <= 8)) continue
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          setFn(modules, isFn, r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1)
        }
      }
    }
  }
  setFn(modules, isFn, 4 * spec.version + 9, 8, true)
  const fnRow8 = atIndex(isFn, 8, 'function row')
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      fnRow8[i] = true
      atIndex(isFn, i, 'function row')[8] = true
    }
  }
  for (let i = size - 8; i < size; i += 1) fnRow8[i] = true
  for (let i = size - 7; i < size; i += 1) atIndex(isFn, i, 'function row')[8] = true
  if (spec.version >= 7) {
    const word = (spec.version << 12) | bchRemainder(spec.version << 12, VERSION_BCH_POLY, 12)
    for (let i = 0; i < 18; i += 1) {
      const dark = ((word >> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = i % 3
      setFn(modules, isFn, a, size - 11 + b, dark)
      setFn(modules, isFn, size - 11 + b, a, dark)
    }
  }
}

function placeDataBits(modules: boolean[][], isFn: boolean[][], codewords: Uint8Array): void {
  const size = modules.length
  const totalBits = codewords.length * 8
  let bitIndex = 0
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx += 1) {
        const col = right - dx
        if (atIndex(atIndex(isFn, row, 'function row'), col, 'function cell')) continue
        if (bitIndex < totalBits) {
          const byte = atIndex(codewords, bitIndex >> 3, 'codeword')
          atIndex(modules, row, 'matrix row')[col] = ((byte >> (7 - (bitIndex & 7))) & 1) === 1
          bitIndex += 1
        }
      }
    }
    upward = !upward
  }
}

function placeFormatInfo(modules: boolean[][], mask: number): void {
  const word = ((mask << 10) | bchRemainder(mask << 10, FORMAT_BCH_POLY, 10)) ^ FORMAT_MASK
  const size = modules.length
  const bit = (i: number): boolean => ((word >> i) & 1) === 1
  const row8 = atIndex(modules, 8, 'matrix row')
  for (let i = 0; i <= 5; i += 1) row8[i] = bit(14 - i)
  row8[7] = bit(8)
  row8[8] = bit(7)
  atIndex(modules, 7, 'matrix row')[8] = bit(6)
  for (let i = 0; i <= 5; i += 1) atIndex(modules, 5 - i, 'matrix row')[8] = bit(5 - i)
  for (let i = 0; i <= 6; i += 1) atIndex(modules, size - 1 - i, 'matrix row')[8] = bit(14 - i)
  for (let i = 0; i <= 7; i += 1) row8[size - 8 + i] = bit(7 - i)
}

function applyMaskAndFormat(base: boolean[][], isFn: boolean[][], mask: number): boolean[][] {
  const size = base.length
  const out = createMatrix(size)
  for (let r = 0; r < size; r += 1) {
    const baseRow = atIndex(base, r, 'matrix row')
    const fnRow = atIndex(isFn, r, 'function row')
    const outRow = atIndex(out, r, 'matrix row')
    for (let c = 0; c < size; c += 1) {
      const dark = atIndex(baseRow, c, 'matrix cell')
      const invert = !atIndex(fnRow, c, 'function cell') && qrMaskCondition(mask, r, c)
      outRow[c] = invert ? !dark : dark
    }
  }
  placeFormatInfo(out, mask)
  return out
}

/** Encodes UTF-8 text into a QR Model 2 matrix (Byte mode, EC level M, versions 1–10). */
export function encodeQr(text: string, scoreMatrix: (modules: boolean[][]) => number): QrMatrix {
  const bytes = UTF8_ENCODER.encode(text)
  const spec = QR_VERSION_SPECS.find((entry) => bytes.length <= entry.byteCapacity)
  if (!spec) {
    throw new RangeError(
      `QR input exceeds version 10 level M capacity (${bytes.length} > ${MAX_QR_BYTES} bytes)`
    )
  }
  const codewords = interleaveBlocks(encodeByteMode(bytes, spec), spec)
  const size = 17 + 4 * spec.version
  const base = createMatrix(size)
  const isFn = createMatrix(size)
  placeFunctionPatterns(base, isFn, spec)
  placeDataBits(base, isFn, codewords)
  let best = applyMaskAndFormat(base, isFn, 0)
  let bestScore = scoreMatrix(best)
  for (let mask = 1; mask < 8; mask += 1) {
    const candidate = applyMaskAndFormat(base, isFn, mask)
    const score = scoreMatrix(candidate)
    if (score < bestScore) {
      bestScore = score
      best = candidate
    }
  }
  return { size, modules: best }
}
