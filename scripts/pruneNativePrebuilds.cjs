'use strict'

const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')

const ARCH_BY_CODE = {
  0: 'ia32',
  1: 'x64',
  2: 'armv7l',
  3: 'arm64',
  4: 'universal',
}

function normalizeArch(arch) {
  if (typeof arch === 'string') return arch
  const mapped = ARCH_BY_CODE[arch]
  if (!mapped) throw new Error(`Unsupported electron-builder arch code: ${String(arch)}`)
  return mapped
}

function allowedPiEnvDirs(platform, arch) {
  const normalizedArch = normalizeArch(arch)
  if (platform === 'darwin') {
    if (normalizedArch === 'universal') return ['pi-env-darwin-arm64', 'pi-env-darwin-x64']
    return [`pi-env-darwin-${normalizedArch}`]
  }
  if (platform === 'win32') return [`pi-env-windows-${normalizedArch}`]
  if (platform === 'linux') return [`pi-env-linux-${normalizedArch}`]
  throw new Error(`Unsupported electron-builder platform: ${platform}`)
}

function resolveResourcesDir(context) {
  if (context.electronPlatformName === 'darwin') {
    const productFilename = context.packager.appInfo.productFilename
    return path.join(context.appOutDir, `${productFilename}.app`, 'Contents', 'Resources')
  }
  return path.join(context.appOutDir, 'resources')
}

function resolveUnpackedNodeModules(context) {
  return path.join(resolveResourcesDir(context), 'app.asar.unpacked', 'node_modules')
}

function resolvePiEnvBinDir(context) {
  return path.join(resolveUnpackedNodeModules(context), '@earendil-works', 'pi-env', 'bin')
}

function resolvePiEnvDaemonsDir(context) {
  return path.join(resolveResourcesDir(context), 'pi-env-daemons')
}

/**
 * Compress every shipped `@earendil-works/pi-env` remote daemon binary into non-executable `.gz`
 * archives under `<Resources>/pi-env-daemons/` before pruning foreign unpacked binaries. This
 * keeps cross-OS SSH deployment working in packaged builds without exposing foreign Mach-O/ELF/PE
 * executables inside `app.asar.unpacked` (preserving macOS codesign/notarization cleanliness).
 */
function archivePiEnvDaemons(binDir, outDir) {
  if (!fs.existsSync(binDir)) {
    throw new Error(`Missing @earendil-works/pi-env bin directory: ${binDir}`)
  }
  fs.mkdirSync(outDir, { recursive: true })
  const entries = fs.readdirSync(binDir).filter((name) => name.startsWith('pi-env-'))
  const archived = []
  for (const dirName of entries) {
    const isWindows = dirName.includes('-windows-')
    const candidate = path.join(binDir, dirName, isWindows ? 'pi-env.exe' : 'pi-env')
    const fallback = path.join(binDir, dirName, 'pi-env')
    const sourceFile = fs.existsSync(candidate) ? candidate : fallback
    if (!fs.existsSync(sourceFile)) continue
    const raw = fs.readFileSync(sourceFile)
    const gz = zlib.gzipSync(raw, { level: 9 })
    fs.writeFileSync(path.join(outDir, `${dirName}.gz`), gz)
    archived.push(`${dirName}.gz`)
  }
  return archived
}

function prunePiEnvBinsDir(binDir, platform, arch) {
  if (!fs.existsSync(binDir)) {
    throw new Error(`Missing @earendil-works/pi-env bin directory: ${binDir}`)
  }
  const keep = new Set(allowedPiEnvDirs(platform, arch))
  const entries = fs.readdirSync(binDir).filter((name) => name.startsWith('pi-env-'))
  const entrySet = new Set(entries)
  const missing = [...keep].filter((name) => !entrySet.has(name))
  if (missing.length > 0) {
    throw new Error(
      `Missing required @earendil-works/pi-env binary dir(s) (${missing.join(', ')}) in ${binDir}`
    )
  }
  const kept = entries.filter((name) => keep.has(name))
  const removed = []
  for (const name of entries) {
    if (keep.has(name)) continue
    fs.rmSync(path.join(binDir, name), { recursive: true, force: true })
    removed.push(name)
  }
  return { kept, removed }
}

async function afterPack(context) {
  const piEnvBinDir = resolvePiEnvBinDir(context)
  const daemonsDir = resolvePiEnvDaemonsDir(context)
  const archived = archivePiEnvDaemons(piEnvBinDir, daemonsDir)
  const piEnv = prunePiEnvBinsDir(piEnvBinDir, context.electronPlatformName, context.arch)
  console.log(
    `[pruneNativePrebuilds] archived=${archived.length} kept=${piEnv.kept.join(',')} removed=${piEnv.removed.length} in ${piEnvBinDir}`
  )
}

afterPack.allowedPiEnvDirs = allowedPiEnvDirs
afterPack.archivePiEnvDaemons = archivePiEnvDaemons
afterPack.prunePiEnvBinsDir = prunePiEnvBinsDir
afterPack.resolvePiEnvBinDir = resolvePiEnvBinDir
afterPack.resolvePiEnvDaemonsDir = resolvePiEnvDaemonsDir

module.exports = afterPack
