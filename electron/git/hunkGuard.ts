import path from 'node:path'

/**
 * Verify that a hunk patch's `+++ b/<path>` (or `--- a/<path>` for renames/new
 * files) matches the requested filePath. Defends against a compromised renderer
 * or remote client shipping a patch that targets a different file.
 */
export function assertHunkTargetsFile(hunkPatch: string, filePath: string): void {
  const normalizedExpected = filePath.replace(/^\.\//, '')
  const pathSegments = normalizedExpected.split('/')
  if (
    normalizedExpected.length === 0 ||
    normalizedExpected !== normalizedExpected.trim() ||
    path.isAbsolute(normalizedExpected) ||
    path.win32.isAbsolute(normalizedExpected) ||
    normalizedExpected.includes('\\') ||
    pathSegments.some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new Error(`Hunk patch has an unsafe file path: ${filePath}`)
  }
  const lines = hunkPatch.split(/\r?\n/)
  const diffHeaders = lines.filter((line) => line.startsWith('diff --git '))
  if (diffHeaders.length !== 1) {
    throw new Error('Hunk patch must target exactly one file')
  }
  const expectedDiffHeader = `diff --git a/${normalizedExpected} b/${normalizedExpected}`
  if (diffHeaders[0] !== expectedDiffHeader) {
    throw new Error('Hunk patch diff header does not match the requested file')
  }
  let sawOldPath = false
  let sawNewPath = false
  for (const line of lines) {
    if (line.startsWith('diff --git ')) continue
    if (line.startsWith('rename from ')) {
      const src = line.slice('rename from '.length).trim()
      if (src !== normalizedExpected) {
        throw new Error(
          `Hunk patch rename source does not match requested file (expected ${normalizedExpected}, got ${src})`
        )
      }
      continue
    }
    if (line.startsWith('rename to ')) {
      const dst = line.slice('rename to '.length).trim()
      if (dst !== normalizedExpected) {
        throw new Error(
          `Hunk patch rename target does not match requested file (expected ${normalizedExpected}, got ${dst})`
        )
      }
      sawNewPath = true
      continue
    }
    if (line.startsWith('--- ')) {
      const src = line.slice(4).trim()
      if (src !== '/dev/null' && src !== `a/${normalizedExpected}`) {
        throw new Error(
          `Hunk patch source path does not match requested file (expected ${normalizedExpected}, got ${src})`
        )
      }
      sawOldPath = true
      continue
    }
    if (line.startsWith('+++ ')) {
      const dst = line.slice(4).trim()
      if (dst === '/dev/null') {
        sawNewPath = true
        continue
      }
      if (!dst.startsWith('b/')) {
        throw new Error(`Malformed hunk patch: missing b/ prefix on +++ line (got ${dst})`)
      }
      if (dst.slice(2) !== normalizedExpected) {
        throw new Error(
          `Hunk patch target path does not match requested file (expected ${normalizedExpected}, got ${dst.slice(2)})`
        )
      }
      sawNewPath = true
    }
  }
  if (!sawOldPath || !sawNewPath) {
    throw new Error('Hunk patch is missing an old or new file header')
  }
}
