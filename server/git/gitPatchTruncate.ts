import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

export const MAX_DIFF_PREVIEW_BYTES = 500_000

const MAX_STDERR_BYTES = 8 * 1024
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/

/** Decode up to `maxBytes` of UTF-8 without emitting U+FFFD for split trailing sequences. */
export function decodeUtf8Prefix(buf: Uint8Array, maxBytes = buf.byteLength): string {
  const len = Math.min(buf.byteLength, Math.max(0, maxBytes))
  const slice = Buffer.from(buf.buffer, buf.byteOffset, len)
  return new StringDecoder('utf8').write(slice)
}

function countHunkLines(bodyLines: readonly string[]): { oldCount: number; newCount: number } {
  let oldCount = 0
  let newCount = 0
  for (const line of bodyLines) {
    if (line.startsWith('\\ No newline')) continue
    if (line.startsWith('+')) newCount++
    else if (line.startsWith('-')) oldCount++
    else {
      oldCount++
      newCount++
    }
  }
  return { oldCount, newCount }
}

/** Cut decoded text at its final newline so previews and patches never split a line. */
export function cutAtLastLine(text: string): string {
  const lastNl = text.lastIndexOf('\n')
  return lastNl >= 0 ? text.slice(0, lastNl + 1) : text
}

function rewriteHunkHeader(
  rawHeader: string,
  match: RegExpExecArray | null,
  bodyLines: readonly string[]
): string {
  if (!match) return rawHeader.replace(/\r$/, '')
  const { oldCount, newCount } = countHunkLines(bodyLines)
  return `@@ -${match[1]},${oldCount} +${match[2]},${newCount} @@${match[3]}`
}

/**
 * Truncate a unified diff patch to at most `maxBytes` (UTF-8), cutting on a line boundary
 * and updating the last `@@` hunk header counts so patch parsers stay consistent.
 */
export function truncateUnifiedPatch(raw: string, maxBytes = MAX_DIFF_PREVIEW_BYTES): string {
  const slice = decodeUtf8Prefix(Buffer.from(raw, 'utf8'), maxBytes)
  const text = cutAtLastLine(slice)

  const lines = text.split('\n')
  if (text.endsWith('\n')) lines.pop()

  let lastHunkIdx = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]?.startsWith('@@ ')) {
      lastHunkIdx = i
      break
    }
  }
  if (lastHunkIdx === -1) return text

  const bodyLines = lines.slice(lastHunkIdx + 1)
  const rawHeader = (lines[lastHunkIdx] ?? '').replace(/\r$/, '')
  const match = HUNK_HEADER_RE.exec(rawHeader)
  const dropTrailingHunk = () =>
    lastHunkIdx > 0 ? `${lines.slice(0, lastHunkIdx).join('\n')}\n` : ''

  if (bodyLines.length === 0) {
    // Single overlong line after `@@`: keep a bounded prefix that fits within `maxBytes`.
    const rest = slice.slice(text.length).replace(/\r$/, '')
    if (rest.length > 0 && (rest[0] === '+' || rest[0] === '-' || rest[0] === ' ')) {
      const rewrittenHeader = rewriteHunkHeader(rawHeader, match, [rest])
      const prefix = `${[...lines.slice(0, lastHunkIdx), rewrittenHeader].join('\n')}\n`
      const budget = maxBytes - Buffer.byteLength(prefix, 'utf8') - 1
      if (budget < 1) return dropTrailingHunk()
      const trimmedRest = decodeUtf8Prefix(Buffer.from(rest, 'utf8'), budget)
      return trimmedRest.length > 0 ? `${prefix}${trimmedRest}\n` : dropTrailingHunk()
    }
    return dropTrailingHunk()
  }

  lines[lastHunkIdx] = rewriteHunkHeader(rawHeader, match, bodyLines)
  while (bodyLines.length > 0 && Buffer.byteLength(`${lines.join('\n')}\n`, 'utf8') > maxBytes) {
    lines.pop()
    bodyLines.pop()
    if (bodyLines.length === 0) return dropTrailingHunk()
    lines[lastHunkIdx] = rewriteHunkHeader(rawHeader, match, bodyLines)
  }
  return `${lines.join('\n')}\n`
}

/** Run `git` with stdout capped to `maxBytes`, returning a valid truncated unified patch if exceeded. */
export function runBoundedGitDiff(
  cwd: string,
  args: readonly string[],
  maxBytes = MAX_DIFF_PREVIEW_BYTES
): Promise<{ stdout: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...args], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const stdoutChunks: Buffer[] = []
    let collectedBytes = 0
    let killedForLimit = false
    let stderrText = ''
    let stderrBytes = 0
    let settled = false

    const finishResolve = (value: { stdout: string; truncated: boolean }) => {
      if (settled) return
      settled = true
      resolve(value)
    }

    const finishReject = (err: Error) => {
      if (settled) return
      settled = true
      reject(err)
    }

    child.stdout.on('data', (chunk: Buffer) => {
      if (killedForLimit) return
      if (collectedBytes + chunk.length > maxBytes) {
        const remaining = maxBytes - collectedBytes
        if (remaining > 0) {
          stdoutChunks.push(chunk.subarray(0, remaining))
          collectedBytes += remaining
        }
        killedForLimit = true
        child.kill()
        return
      }
      stdoutChunks.push(chunk)
      collectedBytes += chunk.length
    })

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes >= MAX_STDERR_BYTES) return
      const remaining = MAX_STDERR_BYTES - stderrBytes
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
      stderrText += slice.toString('utf8')
      stderrBytes += slice.length
    })

    child.on('error', finishReject)

    child.on('close', (code) => {
      const stdoutBuffer = Buffer.concat(stdoutChunks)
      if (killedForLimit) {
        const raw = decodeUtf8Prefix(stdoutBuffer, maxBytes)
        finishResolve({ stdout: truncateUnifiedPatch(raw, maxBytes), truncated: true })
        return
      }
      if (code !== 0) {
        finishReject(new Error(stderrText.trim() || 'git diff failed'))
        return
      }
      finishResolve({ stdout: stdoutBuffer.toString('utf8'), truncated: false })
    })
  })
}
