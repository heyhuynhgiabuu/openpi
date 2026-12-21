import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dataDir = mkdtempSync(path.join(os.tmpdir(), 'openpi-daemon-smoke-'))
const keyFile = path.join(dataDir, 'master.key')
writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
chmodSync(keyFile, 0o600)

const env = {
  ...process.env,
  OPENPI_DATA_DIR: dataDir,
  OPENPI_KEY_FILE: keyFile,
}

function waitForListening(child) {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      reject(new Error(`Daemon smoke timed out.\nstdout: ${stdout}\nstderr: ${stderr}`))
    }, 15_000)
    const onData = (chunk) => {
      stdout += chunk.toString('utf8')
      for (const line of stdout.split('\n')) {
        if (!line.trim().startsWith('{')) continue
        try {
          const parsed = JSON.parse(line)
          if (parsed.event === 'listening') {
            clearTimeout(timer)
            child.stdout.off('data', onData)
            resolve(parsed)
            return
          }
        } catch {
          // Wait for complete JSON line.
        }
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Daemon exited early with code ${code}.\nstderr: ${stderr}`))
    })
  })
}

function runAndWaitExit(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.once('exit', (code) => resolve({ code, stderr }))
  })
}

let first = null
try {
  first = spawn(process.execPath, ['out/daemon/index.js', '--port', '0'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const started = await waitForListening(first)
  const lockPath = path.join(dataDir, 'daemon.lock')
  if (!existsSync(lockPath)) {
    throw new Error(`Expected daemon.lock to exist at ${lockPath}`)
  }

  // Auth-before-body: unauthenticated oversized POST must return 401, not 413/500.
  const res = await fetch(`${started.endpoint}/api/conversations/1/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: started.endpoint },
    body: JSON.stringify({ text: 'x'.repeat(80 * 1024), requestId: 'smoke-1' }),
  })
  if (res.status !== 401) {
    throw new Error(`Expected 401 for unauthenticated POST, got ${res.status}`)
  }

  // Single-writer lock: second daemon targeting same OPENPI_DATA_DIR must exit non-zero.
  const second = await runAndWaitExit(['out/daemon/index.js', '--port', '0'])
  if (second.code === 0 || !/already using/i.test(second.stderr)) {
    throw new Error(
      `Expected second daemon on same dataDir to fail with lock conflict (code=${second.code}, stderr=${second.stderr})`
    )
  }

  // Clean shutdown removes daemon.lock and exits 0.
  const exitPromise = new Promise((resolve) => first.once('exit', (code) => resolve(code)))
  first.kill('SIGTERM')
  const exitCode = await exitPromise
  first = null
  if (exitCode !== 0) {
    throw new Error(`Expected clean SIGTERM exit 0, got ${exitCode}`)
  }
  if (existsSync(lockPath)) {
    throw new Error(`Expected daemon.lock to be removed on clean shutdown (${lockPath})`)
  }
  console.log(`Daemon smoke passed on ${started.endpoint}`)
} finally {
  if (first && first.exitCode === null) first.kill('SIGKILL')
  rmSync(dataDir, { recursive: true, force: true })
}
