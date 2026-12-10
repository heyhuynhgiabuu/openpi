import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'

/**
 * Resolves the `@earendil-works/pi-env` daemon binary for a remote SSH platform.
 *
 * In dev/test runs, `packagedPath` exists directly in `node_modules/@earendil-works/pi-env/bin/`.
 * In packaged Electron builds, foreign binaries are gzipped under `<resourcesPath>/pi-env-daemons/`
 * so `app.asar.unpacked` contains zero foreign executables; this resolver atomically decompresses
 * the requested archive once into `<cacheDir>` and returns the cached path.
 */

export interface RemoteDaemonTarget {
  platform: 'linux' | 'android' | 'darwin' | 'windows'
  arch: 'x64' | 'arm64'
}

export interface PiEnvDaemonResolverOptions {
  resourcesPath: string
  cacheDir: string
  appVersion: string
}

export function createPiEnvDaemonResolver(options: PiEnvDaemonResolverOptions) {
  return (remote: RemoteDaemonTarget, defaultPackagedPath: string): string => {
    if (existsSync(defaultPackagedPath)) return defaultPackagedPath

    const dirName = `pi-env-${remote.platform}-${remote.arch}`
    const archivePath = path.join(options.resourcesPath, 'pi-env-daemons', `${dirName}.gz`)
    if (!existsSync(archivePath)) {
      throw new Error(
        `Missing remote pi-env daemon for ${remote.platform}-${remote.arch} (checked ${defaultPackagedPath} and ${archivePath})`
      )
    }

    const versionDir = path.join(options.cacheDir, options.appVersion)
    const fileName = remote.platform === 'windows' ? `${dirName}.exe` : dirName
    const targetPath = path.join(versionDir, fileName)
    if (existsSync(targetPath)) return targetPath

    mkdirSync(versionDir, { recursive: true })
    const raw = gunzipSync(readFileSync(archivePath))
    const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`
    writeFileSync(tmpPath, raw)
    renameSync(tmpPath, targetPath)
    return targetPath
  }
}
