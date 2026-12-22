import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function shQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function parseArgs(argv) {
  let binDir =
    process.env.COCA_BIN_DIR?.trim() ||
    process.env.OPENPI_BIN_DIR?.trim() ||
    path.join(os.homedir(), '.local', 'bin')
  let force = false
  let legacyAlias = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--bin-dir') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) throw new Error('Missing value for --bin-dir')
      binDir = next
      i += 1
    } else if (arg === '--force') {
      force = true
    } else if (arg === '--legacy-alias') {
      legacyAlias = true
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/install-cli-shim.mjs [--bin-dir <dir>] [--force] [--legacy-alias]'
      )
      process.exit(0)
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return { binDir: path.resolve(binDir), force, legacyAlias }
}

function readExistingStat(targetPath) {
  try {
    return fs.lstatSync(targetPath)
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
    return null
  }
}

function assertWritableShim(shimPath, force) {
  const existingStat = readExistingStat(shimPath)
  if (existingStat && !force) {
    const kind = existingStat.isSymbolicLink() ? 'symlink' : 'file'
    console.error(
      `Error: Refusing to overwrite existing ${kind} at ${shimPath} (pass --force to replace).`
    )
    process.exit(1)
  }
  if (existingStat?.isDirectory()) {
    console.error(`Error: Refusing to overwrite directory at ${shimPath}.`)
    process.exit(1)
  }
}

function writeShimAtomic(shimPath, content) {
  // Write to a sibling temp file and rename so we replace an existing symlink instead of following it.
  const tmpPath = `${shimPath}.${process.pid}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmpPath, content, { flag: 'wx', mode: 0o755 })
    if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o755)
    fs.renameSync(tmpPath, shimPath)
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup of temp shim.
    }
    throw err
  }
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cliBundle = path.join(repoRoot, 'out', 'cli', 'index.js')
const { binDir, force, legacyAlias } = parseArgs(process.argv.slice(2))

if (!force && !fs.existsSync(cliBundle)) {
  console.error(`Error: ${cliBundle} is missing. Run \`npm run build\` first (or pass --force).`)
  process.exit(1)
}

const targets = legacyAlias
  ? [
      { name: 'coca', comment: '# Coca CLI launcher shim (source checkout)' },
      { name: 'openpi', comment: '# Legacy OpenPi alias shim for Coca CLI (source checkout)' },
    ]
  : [{ name: 'coca', comment: '# Coca CLI launcher shim (source checkout)' }]

// Validate all requested targets before writing any shim.
for (const target of targets) {
  assertWritableShim(path.join(binDir, target.name), force)
}

fs.mkdirSync(binDir, { recursive: true })
const nodeBin = process.execPath
for (const target of targets) {
  const shimPath = path.join(binDir, target.name)
  const shim = [
    '#!/bin/sh',
    target.comment,
    `exec ${shQuote(nodeBin)} ${shQuote(cliBundle)} "$@"`,
    '',
  ].join('\n')
  writeShimAtomic(shimPath, shim)
  console.log(`Installed Coca CLI shim: ${shimPath} -> ${cliBundle}`)
}

if (!legacyAlias) {
  const legacyShimPath = path.join(binDir, 'openpi')
  if (readExistingStat(legacyShimPath)) {
    console.log(
      `Note: legacy shim ${legacyShimPath} left untouched (pass --legacy-alias --force to update it).`
    )
  }
}

const pathEnv = process.env.PATH ?? ''
if (!pathEnv.split(path.delimiter).includes(binDir)) {
  console.log(`Note: ${binDir} is not on your PATH. Add this to your shell profile:`)
  console.log(`  export PATH=${shQuote(binDir)}:"$PATH"`)
}
