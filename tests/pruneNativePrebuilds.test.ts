import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import pruneHook from '../scripts/pruneNativePrebuilds.cjs'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-prune-native-'))
  tempDirs.push(dir)
  return dir
}

function seedPiEnvBins(binDir: string): void {
  for (const dirName of [
    'pi-env-darwin-arm64',
    'pi-env-darwin-x64',
    'pi-env-linux-x64',
    'pi-env-windows-x64',
  ]) {
    fs.mkdirSync(path.join(binDir, dirName), { recursive: true })
    fs.writeFileSync(path.join(binDir, dirName, 'pi-env'), 'bin')
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('pruneNativePrebuilds', () => {
  it('keeps only darwin-arm64 in a macOS arm64 app bundle', async () => {
    const appOutDir = makeTempDir()
    const binDir = path.join(
      appOutDir,
      'OpenPi.app',
      'Contents',
      'Resources',
      'app.asar.unpacked',
      'node_modules',
      '@earendil-works',
      'pi-env',
      'bin'
    )
    seedPiEnvBins(binDir)

    await pruneHook({
      electronPlatformName: 'darwin',
      arch: 3, // arm64
      appOutDir,
      packager: { appInfo: { productFilename: 'OpenPi' } },
    })

    expect(fs.readdirSync(binDir)).toEqual(['pi-env-darwin-arm64'])
    const daemonsDir = path.join(appOutDir, 'OpenPi.app', 'Contents', 'Resources', 'pi-env-daemons')
    expect(fs.readdirSync(daemonsDir).sort()).toEqual([
      'pi-env-darwin-arm64.gz',
      'pi-env-darwin-x64.gz',
      'pi-env-linux-x64.gz',
      'pi-env-windows-x64.gz',
    ])
  })

  it('keeps both darwin arches for a macOS universal build', () => {
    const binDir = makeTempDir()
    seedPiEnvBins(binDir)
    const result = pruneHook.prunePiEnvBinsDir(binDir, 'darwin', 'universal')
    expect(result.kept.sort()).toEqual(['pi-env-darwin-arm64', 'pi-env-darwin-x64'])
    expect(fs.readdirSync(binDir).sort()).toEqual(['pi-env-darwin-arm64', 'pi-env-darwin-x64'])
  })

  it.each([
    { platform: 'win32', arch: 1, expected: 'pi-env-windows-x64' },
    { platform: 'linux', arch: 1, expected: 'pi-env-linux-x64' },
  ])('prunes non-darwin unpacked resources for $platform', async ({ platform, arch, expected }) => {
    const appOutDir = makeTempDir()
    const binDir = path.join(
      appOutDir,
      'resources',
      'app.asar.unpacked',
      'node_modules',
      '@earendil-works',
      'pi-env',
      'bin'
    )
    seedPiEnvBins(binDir)

    await pruneHook({
      electronPlatformName: platform,
      arch,
      appOutDir,
      packager: { appInfo: { productFilename: 'OpenPi' } },
    })

    expect(fs.readdirSync(binDir)).toEqual([expected])
  })

  it('throws if the target @earendil-works/pi-env binary directory is missing', () => {
    const binDir = makeTempDir()
    fs.mkdirSync(path.join(binDir, 'pi-env-linux-x64'), { recursive: true })
    expect(() => pruneHook.prunePiEnvBinsDir(binDir, 'darwin', 'arm64')).toThrow(
      /Missing required @earendil-works\/pi-env binary dir.*pi-env-darwin-arm64/
    )
  })
})
