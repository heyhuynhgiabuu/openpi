import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  compressAssetBuffer,
  negotiateEncoding,
  negotiateEncodingPreference,
  openRegularFileNoFollow,
  readRegularFileNoFollow,
} from '../electron/remote/staticAsset'

const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('electron/remote/staticAsset', () => {
  it('negotiates br/gzip strictly respecting q values, case, *, and header length cap', () => {
    expect(negotiateEncoding(undefined)).toBe('identity')
    expect(negotiateEncoding('')).toBe('identity')
    expect(negotiateEncoding('br')).toBe('br')
    expect(negotiateEncoding('gzip')).toBe('gzip')
    expect(negotiateEncoding('br, gzip')).toBe('br')
    expect(negotiateEncoding('BR, GZip')).toBe('br')
    expect(negotiateEncoding(['gzip', 'br'])).toBe('br')
    expect(negotiateEncoding('br;q=0, gzip')).toBe('gzip')
    expect(negotiateEncoding('gzip;q=1, br;q=0.5')).toBe('gzip')
    expect(negotiateEncoding('br;q=0.5, br;q=0, gzip;q=0.2')).toBe('gzip')
    expect(negotiateEncoding('br;q=2, gzip;q=abc')).toBe('identity')
    expect(negotiateEncoding('br;q=0;q=1')).toBe('identity')
    expect(negotiateEncoding('br;foo=bar')).toBe('identity')
    expect(negotiateEncoding('*')).toBe('identity')
    expect(negotiateEncoding('deflate, zstd')).toBe('identity')
    expect(negotiateEncoding(`br, ${'x'.repeat(520)}`)).toBe('identity')
    expect(negotiateEncoding('identity;q=1, gzip;q=0.1')).toBe('identity')
    expect(negotiateEncoding('identity;q=0.5, br;q=0.5')).toBe('br')
    expect(negotiateEncodingPreference('gzip, identity;q=0')).toEqual({
      encoding: 'gzip',
      allowIdentityFallback: false,
    })
    expect(negotiateEncodingPreference('identity;q=0.5, identity;q=0, gzip;q=0.2')).toEqual({
      encoding: 'gzip',
      allowIdentityFallback: false,
    })
    expect(negotiateEncodingPreference('identity;q=0')).toEqual({
      encoding: 'identity',
      allowIdentityFallback: false,
    })
  })

  it('compresses compressible payloads >= 1024 B and honors identity fallback policy', async () => {
    const small = Buffer.from('console.log(1);'.repeat(20))
    expect(small.byteLength).toBeLessThan(1024)
    expect(await compressAssetBuffer(small, 'br')).toEqual({ body: small, encoding: 'identity' })
    expect(await compressAssetBuffer(small, 'gzip')).toEqual({ body: small, encoding: 'identity' })
    const forcedSmall = await compressAssetBuffer(small, 'gzip', { allowIdentityFallback: false })
    expect(forcedSmall.encoding).toBe('gzip')
    expect(zlib.gunzipSync(forcedSmall.body)).toEqual(small)

    const large = Buffer.from('export const message = "hello openpi static assets";\n'.repeat(80))
    const br = await compressAssetBuffer(large, 'br')
    expect(br.encoding).toBe('br')
    expect(br.body.byteLength).toBeLessThan(large.byteLength)
    expect(zlib.brotliDecompressSync(br.body)).toEqual(large)

    const gz = await compressAssetBuffer(large, 'gzip')
    expect(gz.encoding).toBe('gzip')
    expect(gz.body.byteLength).toBeLessThan(large.byteLength)
    expect(zlib.gunzipSync(gz.body)).toEqual(large)

    const random = randomBytes(2048)
    const fallback = await compressAssetBuffer(random, 'gzip')
    expect(fallback.encoding).toBe('identity')
    expect(fallback.body).toEqual(random)
    const forcedRandom = await compressAssetBuffer(random, 'gzip', { allowIdentityFallback: false })
    expect(forcedRandom.encoding).toBe('gzip')
    expect(zlib.gunzipSync(forcedRandom.body)).toEqual(random)
  })

  it('rejects symlinks and directories when reading regular files without following links', async () => {
    const dir = makeTempDir('openpi-static-')
    const target = path.join(dir, 'real.js')
    const link = path.join(dir, 'link.js')
    const subdir = path.join(dir, 'sub')
    writeFileSync(target, 'ok')
    mkdirSync(subdir)
    symlinkSync(target, link)

    expect((await readRegularFileNoFollow(target))?.toString('utf8')).toBe('ok')
    expect(await readRegularFileNoFollow(link)).toBeNull()
    expect(await readRegularFileNoFollow(subdir)).toBeNull()
    expect(await readRegularFileNoFollow(path.join(dir, 'missing.js'))).toBeNull()

    // Simulate a symlink/file swap between lstat and open (the missing O_NOFOLLOW Windows path).
    const realStat = await fsPromises.lstat(target, { bigint: true })
    const realOpen = fsPromises.open.bind(fsPromises)
    let closeSpy: ReturnType<typeof vi.spyOn> | undefined
    vi.spyOn(fsPromises, 'lstat').mockResolvedValueOnce({
      ...realStat,
      ino: realStat.ino + 1n,
      isFile: () => true,
      isSymbolicLink: () => false,
    })
    vi.spyOn(fsPromises, 'open').mockImplementationOnce(async (...args) => {
      const handle = await realOpen(...args)
      closeSpy = vi.spyOn(handle, 'close')
      return handle
    })
    expect(await openRegularFileNoFollow(target)).toBeNull()
    expect(closeSpy).toHaveBeenCalledTimes(1)
  })
})
