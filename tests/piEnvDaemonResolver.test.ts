import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { createPiEnvDaemonResolver } from '../electron/services/piEnvDaemonResolver'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('createPiEnvDaemonResolver', () => {
  it('returns the default packaged path when present in dev/test', () => {
    const dir = makeTempDir('openpi-daemon-dev-')
    const devBin = path.join(dir, 'pi-env')
    fs.writeFileSync(devBin, 'raw-binary')

    const resolve = createPiEnvDaemonResolver({
      resourcesPath: path.join(dir, 'resources'),
      cacheDir: path.join(dir, 'cache'),
      appVersion: '0.6.0',
    })
    expect(resolve({ platform: 'linux', arch: 'x64' }, devBin)).toBe(devBin)
  })

  it('gunzips and caches archived remote daemon when unpacked binary is absent', () => {
    const dir = makeTempDir('openpi-daemon-pkg-')
    const resourcesPath = path.join(dir, 'Resources')
    const archiveDir = path.join(resourcesPath, 'pi-env-daemons')
    fs.mkdirSync(archiveDir, { recursive: true })
    const payload = Buffer.from('#!/bin/sh\necho fake-linux-daemon\n')
    fs.writeFileSync(path.join(archiveDir, 'pi-env-linux-x64.gz'), zlib.gzipSync(payload))

    const cacheDir = path.join(dir, 'cache')
    const resolve = createPiEnvDaemonResolver({
      resourcesPath,
      cacheDir,
      appVersion: '0.6.0',
    })
    const missingDefault = path.join(dir, 'app.asar.unpacked', 'pi-env-linux-x64', 'pi-env')
    const extracted = resolve({ platform: 'linux', arch: 'x64' }, missingDefault)
    expect(fs.readFileSync(extracted)).toEqual(payload)
    // Second call hits cache without re-extracting.
    expect(resolve({ platform: 'linux', arch: 'x64' }, missingDefault)).toBe(extracted)
  })

  it('throws clearly when neither unpacked binary nor .gz archive exists', () => {
    const dir = makeTempDir('openpi-daemon-miss-')
    const resolve = createPiEnvDaemonResolver({
      resourcesPath: path.join(dir, 'Resources'),
      cacheDir: path.join(dir, 'cache'),
      appVersion: '0.6.0',
    })
    expect(() =>
      resolve({ platform: 'linux', arch: 'arm64' }, path.join(dir, 'missing', 'pi-env'))
    ).toThrow(/pi-env-linux-arm64\.gz/)
  })
})
