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

function resolvePrebuildsDir(context) {
  if (context.electronPlatformName === 'darwin') {
    const productFilename = context.packager.appInfo.productFilename
    return path.join(
      context.appOutDir,
      `${productFilename}.app`,
      'Contents',
      'Resources',
      'app.asar.unpacked',
      'node_modules',
      'better-sqlite3',
      'prebuilds'
    )
  }
  return path.join(
    context.appOutDir,
    'resources',
    'app.asar.unpacked',
    'node_modules',
    'better-sqlite3',
    'prebuilds'
  )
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

async function afterPack(context) {
  const prebuildsDir = resolvePrebuildsDir(context)
  const { kept, removed } = prunePrebuildsDir(
    prebuildsDir,
    context.electronPlatformName,
    context.arch
  )
  console.log(
    `[pruneBetterSqlitePrebuilds] kept=${kept.join(',')} removed=${removed.length} in ${prebuildsDir}`
  )
}

afterPack.allowedPrebuilds = allowedPrebuilds
afterPack.prunePrebuildsDir = prunePrebuildsDir
afterPack.resolvePrebuildsDir = resolvePrebuildsDir

module.exports = afterPack
