'use strict'

const fs = require('node:fs')
const path = require('node:path')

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

function allowedPrebuilds(platform, arch) {
  const normalizedArch = normalizeArch(arch)
  if (platform === 'darwin') {
    if (normalizedArch === 'universal') return ['darwin-arm64.node', 'darwin-x64.node']
    return [`darwin-${normalizedArch}.node`]
  }
  if (platform === 'win32') {
    return [`win32-${normalizedArch}.node`]
  }
  if (platform === 'linux') {
    return [`linux-${normalizedArch}.node`, `linuxmusl-${normalizedArch}.node`]
  }
  throw new Error(`Unsupported electron-builder platform: ${platform}`)
}

function allowedPiEnvDirs(platform, arch) {
  const normalizedArch = normalizeArch(arch)
  if (platform === 'darwin') {
    if (normalizedArch === 'universal') return ['pi-env-darwin-arm64', 'pi-env-darwin-x64']
    return [`pi-env-darwin-${normalizedArch}`]
  }
  if (platform === 'win32') {
    return [`pi-env-windows-${normalizedArch}`]
  }
  if (platform === 'linux') {
    return [`pi-env-linux-${normalizedArch}`]
  }
  throw new Error(`Unsupported electron-builder platform: ${platform}`)
}

function resolveUnpackedNodeModules(context) {
  if (context.electronPlatformName === 'darwin') {
    const productFilename = context.packager.appInfo.productFilename
    return path.join(
      context.appOutDir,
      `${productFilename}.app`,
      'Contents',
      'Resources',
      'app.asar.unpacked',
      'node_modules'
    )
  }
  return path.join(context.appOutDir, 'resources', 'app.asar.unpacked', 'node_modules')
}

function resolvePrebuildsDir(context) {
  return path.join(resolveUnpackedNodeModules(context), 'better-sqlite3', 'prebuilds')
}

function resolvePiEnvBinDir(context) {
  return path.join(resolveUnpackedNodeModules(context), '@earendil-works', 'pi-env', 'bin')
}

function prunePrebuildsDir(prebuildsDir, platform, arch) {
  if (!fs.existsSync(prebuildsDir)) {
    throw new Error(`Missing better-sqlite3 prebuilds directory: ${prebuildsDir}`)
  }
  const keep = new Set(allowedPrebuilds(platform, arch))
  const entries = fs.readdirSync(prebuildsDir).filter((name) => name.endsWith('.node'))
  const entrySet = new Set(entries)
  const missing = [...keep].filter((name) => !entrySet.has(name))
  if (missing.length > 0) {
    throw new Error(
      `Missing required better-sqlite3 prebuild(s) (${missing.join(', ')}) in ${prebuildsDir}`
    )
  }
  const kept = entries.filter((name) => keep.has(name))
  const removed = []
  for (const name of entries) {
    if (keep.has(name)) continue
    fs.rmSync(path.join(prebuildsDir, name), { force: true })
    removed.push(name)
  }
  return { kept, removed }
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
  const prebuildsDir = resolvePrebuildsDir(context)
  const sqlite = prunePrebuildsDir(prebuildsDir, context.electronPlatformName, context.arch)
  console.log(
    `[pruneBetterSqlitePrebuilds] kept=${sqlite.kept.join(',')} removed=${sqlite.removed.length} in ${prebuildsDir}`
  )

  const piEnvBinDir = resolvePiEnvBinDir(context)
  const piEnv = prunePiEnvBinsDir(piEnvBinDir, context.electronPlatformName, context.arch)
  console.log(
    `[prunePiEnvBins] kept=${piEnv.kept.join(',')} removed=${piEnv.removed.length} in ${piEnvBinDir}`
  )
}

afterPack.allowedPrebuilds = allowedPrebuilds
afterPack.allowedPiEnvDirs = allowedPiEnvDirs
afterPack.prunePrebuildsDir = prunePrebuildsDir
afterPack.prunePiEnvBinsDir = prunePiEnvBinsDir
afterPack.resolvePrebuildsDir = resolvePrebuildsDir
afterPack.resolvePiEnvBinDir = resolvePiEnvBinDir

module.exports = afterPack
