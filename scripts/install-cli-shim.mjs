import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function shQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function parseArgs(argv) {
  let binDir = process.env.OPENPI_BIN_DIR?.trim() || path.join(os.homedir(), '.local', 'bin')
  let force = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--bin-dir') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) throw new Error('Missing value for --bin-dir')
      binDir = next
      i += 1
    } else if (arg === '--force') {
      force = true
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/install-cli-shim.mjs [--bin-dir <dir>] [--force]')
      process.exit(0)
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return { binDir: path.resolve(binDir), force }
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cliBundle = path.join(repoRoot, 'out', 'cli', 'index.js')
const { binDir, force } = parseArgs(process.argv.slice(2))

if (!force && !fs.existsSync(cliBundle)) {
  console.error(`Error: ${cliBundle} is missing. Run \`npm run build\` first (or pass --force).`)
  process.exit(1)
}

fs.mkdirSync(binDir, { recursive: true })
const shimPath = path.join(binDir, 'openpi')
const nodeBin = process.execPath
const shim = [
  '#!/bin/sh',
  '# OpenPi CLI launcher shim (source checkout)',
  `exec ${shQuote(nodeBin)} ${shQuote(cliBundle)} "$@"`,
  '',
].join('\n')

fs.writeFileSync(shimPath, shim, { mode: 0o755 })
if (process.platform !== 'win32') fs.chmodSync(shimPath, 0o755)
console.log(`Installed OpenPi CLI shim: ${shimPath} -> ${cliBundle}`)

const pathEnv = process.env.PATH ?? ''
if (!pathEnv.split(path.delimiter).includes(binDir)) {
  console.log(`Note: ${binDir} is not on your PATH. Add this to your shell profile:`)
  console.log(`  export PATH="${binDir}:$PATH"`)
}
