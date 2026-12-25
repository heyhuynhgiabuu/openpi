export interface NdjsonLineReaderOptions {
  readonly maxLineBytes: number
  readonly onLine: (line: string) => void
  readonly onOverflow: (error: Error) => void
}

/**
 * Splits raw UTF-8 byte chunks on `0x0a` (`\n`, never present inside multi-byte UTF-8
 * sequences) and enforces `maxLineBytes` strictly per line and incomplete tail.
 */
export function createNdjsonLineReader(options: NdjsonLineReaderOptions): (chunk: Buffer) => void {
  const { maxLineBytes, onLine, onOverflow } = options
  let pendingChunks: Buffer[] = []
  let pendingBytes = 0
  let failed = false

  const fail = (): void => {
    failed = true
    pendingChunks = []
    pendingBytes = 0
    onOverflow(new Error('IPC frame exceeded size limit'))
  }

  return (chunk: Buffer): void => {
    if (failed || chunk.length === 0) return
    let offset = 0
    while (offset < chunk.length) {
      const nl = chunk.indexOf(0x0a, offset)
      if (nl === -1) {
        const rest = chunk.subarray(offset)
        if (pendingBytes + rest.length > maxLineBytes) {
          fail()
          return
        }
        pendingChunks.push(rest)
        pendingBytes += rest.length
        return
      }
      const part = chunk.subarray(offset, nl)
      const lineBytes = pendingBytes + part.length
      if (lineBytes > maxLineBytes) {
        fail()
        return
      }
      const fullLine =
        pendingChunks.length === 0 ? part : Buffer.concat([...pendingChunks, part], lineBytes)
      pendingChunks = []
      pendingBytes = 0
      const line = fullLine.toString('utf8').trim()
      if (line.length > 0) onLine(line)
      offset = nl + 1
    }
  }
}
