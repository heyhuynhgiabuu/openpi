import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SUPPORTED_ARCHES = ['arm64', 'x64']
const NATIVE_PACKAGE_PREFIXES = [
  '@ff-labs/fff-bin-darwin',
  '@lydell/node-pty-darwin',
  '@yuuang/ffi-rs-darwin',
]

export function expectedMacNativePackages(arch) {
  if (!SUPPORTED_ARCHES.includes(arch)) {
    throw new Error(`Unsupported macOS architecture: ${arch}`)
  }
  return NATIVE_PACKAGE_PREFIXES.map((name) => `${name}-${arch}`)
}

export function hasMacArchitecture(description, arch) {
  if (!SUPPORTED_ARCHES.includes(arch)) return false
  const marker = arch === 'x64' ? 'x86_64' : 'arm64'
  return description.includes(marker)
}

function assertMachOArchitecture(path, arch) {
  const description = execFileSync('file', ['-b', path], { encoding: 'utf8' })
  if (!hasMacArchitecture(description, arch)) {
    const marker = arch === 'x64' ? 'x86_64' : 'arm64'
    throw new Error(`Expected ${path} to contain ${marker}; got: ${description.trim()}`)
  }
}

/** The fixed files the remote shell serves (electron/remote/shell.ts), packaged under pwa/. */
export const PWA_SHELL_FILES = ['index.html', 'app.js', 'app.css']

/** Non-code resources the app reads at runtime from `Contents/Resources`. */
export function assertPackagedResources(resourcesDir) {
  const changelog = resolve(resourcesDir, 'CHANGELOG.md')
  if (!existsSync(changelog)) {
    throw new Error(`Missing packaged changelog: ${changelog}`)
  }

  const daemonsDir = resolve(resourcesDir, 'pi-env-daemons')
  for (const archive of ['pi-env-linux-x64.gz', 'pi-env-linux-arm64.gz']) {
    const archivePath = resolve(daemonsDir, archive)
    if (!existsSync(archivePath)) {
      throw new Error(`Missing packaged remote pi-env daemon archive: ${archivePath}`)
    }
  }

  for (const file of PWA_SHELL_FILES) {
    const shellPath = resolve(resourcesDir, 'pwa', file)
    if (!existsSync(shellPath)) {
      throw new Error(`Missing packaged remote shell file: ${shellPath}`)
    }
  }
}

export function verifyMacPackage(version, arch, projectDir = process.cwd()) {
  const releaseDir = resolve(projectDir, 'release', version)
  const appDirName = arch === 'arm64' ? 'mac-arm64' : 'mac'
  const appDir = resolve(releaseDir, appDirName, 'OpenPi.app')
  const resourcesDir = resolve(appDir, 'Contents', 'Resources')
  const unpackedModules = resolve(resourcesDir, 'app.asar.unpacked', 'node_modules')

  if (!existsSync(appDir)) {
    throw new Error(`Missing packaged application: ${appDir}`)
  }

  const framework = resolve(
    appDir,
    'Contents',
    'Frameworks',
    'Electron Framework.framework',
    'Versions',
    'A',
    'Electron Framework'
  )
  assertMachOArchitecture(framework, arch)

  const nativeFiles = [
    resolve(unpackedModules, '@ff-labs', `fff-bin-darwin-${arch}`, 'libfff_c.dylib'),
    resolve(
      unpackedModules,
      '@lydell',
      `node-pty-darwin-${arch}`,
      'prebuilds',
      `darwin-${arch}`,
      'pty.node'
    ),
    resolve(unpackedModules, '@yuuang', `ffi-rs-darwin-${arch}`, `ffi-rs.darwin-${arch}.node`),
    resolve(unpackedModules, '@earendil-works', 'pi-env', 'bin', `pi-env-darwin-${arch}`, 'pi-env'),
  ]

  for (const path of nativeFiles) {
    if (!existsSync(path)) {
      throw new Error(`Missing ${arch} native dependency: ${path}`)
    }
    assertMachOArchitecture(path, arch)
  }

  const piEnvBinDir = resolve(unpackedModules, '@earendil-works', 'pi-env', 'bin')
  const expectedPiEnvDir = `pi-env-darwin-${arch}`
  const foreignPiEnvDirs = readdirSync(piEnvBinDir).filter(
    (name) => name.startsWith('pi-env-') && name !== expectedPiEnvDir
  )
  if (foreignPiEnvDirs.length > 0) {
    throw new Error(
      `Packaged application contains foreign @earendil-works/pi-env binaries: ${foreignPiEnvDirs.join(', ')}`
    )
  }

  const oppositeArch = arch === 'arm64' ? 'x64' : 'arm64'
  for (const packageName of expectedMacNativePackages(oppositeArch)) {
    if (existsSync(resolve(unpackedModules, packageName))) {
      throw new Error(`Packaged application contains wrong-architecture dependency: ${packageName}`)
    }
  }

  assertPackagedResources(resourcesDir)

  return { appDir, nativeFiles }
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isCli) {
  const [version, arch] = process.argv.slice(2)
  if (!version || !arch) {
    console.error('Usage: node scripts/verifyMacPackage.mjs <version> <arm64|x64>')
    process.exit(1)
  }

  try {
    const result = verifyMacPackage(version, arch)
    console.log(`Verified ${arch} macOS package: ${result.appDir}`)
    for (const path of result.nativeFiles) console.log(`Verified native binary: ${path}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
