import fs from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { err, FileError, ok, type TextLineReader } from '@earendil-works/pi-durable/env'

const STREAM_CHUNK_BYTES = 65_536

/**
 * Incrementally stream UTF-8 text lines from an already-verified `O_NOFOLLOW` file descriptor
 * in 64 KiB chunks so small `maxLines` reads never load whole large files into memory.
 */
export function createFdTextLineReader(
  fd: number,
  rawPath: string,
  closeFd: () => void,
  mapErr: (error: unknown, path: string) => FileError
): TextLineReader {
  const decoder = new StringDecoder('utf8')
  const chunkBuf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES)
  let pending = ''
  let eof = false
  let closed = false
  let firstChunk = true

  const readNextChunk = (): Promise<number> =>
    new Promise((resolve, reject) => {
      fs.read(fd, chunkBuf, 0, chunkBuf.length, null, (readErr, bytesRead) => {
        if (readErr) reject(readErr)
        else resolve(bytesRead)
      })
    })

  return {
    async readLine(ctx) {
      if (ctx.abortSignal?.aborted) return err(new FileError('aborted', 'aborted', rawPath))
      if (closed) return ok(undefined)

      while (pending.indexOf('\n') === -1 && !eof) {
        let bytesRead: number
        try {
          bytesRead = await readNextChunk()
        } catch (error) {
          closed = true
          closeFd()
          return err(mapErr(error, rawPath))
        }
        if (ctx.abortSignal?.aborted) return err(new FileError('aborted', 'aborted', rawPath))
        if (bytesRead === 0) {
          eof = true
          pending += decoder.end()
          closeFd()
          break
        }
        let decoded = decoder.write(chunkBuf.subarray(0, bytesRead))
        if (firstChunk) {
          firstChunk = false
          if (decoded.startsWith('\uFEFF')) decoded = decoded.slice(1)
        }
        pending += decoded
      }

      const nl = pending.indexOf('\n')
      if (nl !== -1) {
        const lineEnd = nl > 0 && pending.charCodeAt(nl - 1) === 13 ? nl - 1 : nl
        const text = pending.slice(0, lineEnd)
        pending = pending.slice(nl + 1)
        return ok({ text, terminated: true })
      }
      if (pending.length === 0) return ok(undefined)
      const text = pending
      pending = ''
      return ok({ text, terminated: false })
    },

    async close() {
      closed = true
      pending = ''
      closeFd()
    },
  }
}
