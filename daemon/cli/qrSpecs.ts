/** Maximum UTF-8 byte length supported by QR version 10 at error-correction level M. */
export const MAX_QR_BYTES = 213

export interface QrMatrix {
  readonly size: number
  readonly modules: boolean[][]
}

export interface QrVersionSpec {
  readonly version: number
  readonly byteCapacity: number
  readonly ecPerBlock: number
  readonly g1Blocks: number
  readonly g1Data: number
  readonly g2Blocks: number
  readonly g2Data: number
  readonly alignmentCenters: readonly number[]
}

/** ISO/IEC 18004 Table 9 (Level M) and Annex E (alignment coordinates), versions 1–10. */
export const QR_VERSION_SPECS: readonly QrVersionSpec[] = [
  {
    version: 1,
    byteCapacity: 14,
    ecPerBlock: 10,
    g1Blocks: 1,
    g1Data: 16,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [],
  },
  {
    version: 2,
    byteCapacity: 26,
    ecPerBlock: 16,
    g1Blocks: 1,
    g1Data: 28,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 18],
  },
  {
    version: 3,
    byteCapacity: 42,
    ecPerBlock: 26,
    g1Blocks: 1,
    g1Data: 44,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 22],
  },
  {
    version: 4,
    byteCapacity: 62,
    ecPerBlock: 18,
    g1Blocks: 2,
    g1Data: 32,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 26],
  },
  {
    version: 5,
    byteCapacity: 84,
    ecPerBlock: 24,
    g1Blocks: 2,
    g1Data: 43,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 30],
  },
  {
    version: 6,
    byteCapacity: 106,
    ecPerBlock: 16,
    g1Blocks: 4,
    g1Data: 27,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 34],
  },
  {
    version: 7,
    byteCapacity: 122,
    ecPerBlock: 18,
    g1Blocks: 4,
    g1Data: 31,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 22, 38],
  },
  {
    version: 8,
    byteCapacity: 152,
    ecPerBlock: 22,
    g1Blocks: 2,
    g1Data: 38,
    g2Blocks: 2,
    g2Data: 39,
    alignmentCenters: [6, 24, 42],
  },
  {
    version: 9,
    byteCapacity: 180,
    ecPerBlock: 22,
    g1Blocks: 3,
    g1Data: 36,
    g2Blocks: 2,
    g2Data: 37,
    alignmentCenters: [6, 26, 46],
  },
  {
    version: 10,
    byteCapacity: 213,
    ecPerBlock: 26,
    g1Blocks: 4,
    g1Data: 43,
    g2Blocks: 1,
    g2Data: 44,
    alignmentCenters: [6, 28, 50],
  },
]

export function atIndex<T>(arr: ArrayLike<T>, index: number, label: string): T {
  const value = arr[index]
  if (value === undefined) {
    throw new RangeError(`QR ${label} index out of range: ${index} (length ${arr.length})`)
  }
  return value
}

export function qrMaskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0
    case 1:
      return r % 2 === 0
    case 2:
      return c % 3 === 0
    case 3:
      return (r + c) % 3 === 0
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    default:
      return false
  }
}
