import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dataDir = mkdtempSync(path.join(os.tmpdir(), 'coca-daemon-smoke-'))
const keyFile = path.join(dataDir, 'master.key')
writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
chmodSync(keyFile, 0o600)

const env = {
  ...process.env,
  COCA_DATA_DIR: dataDir,
  COCA_KEY_FILE: keyFile,
}

function waitForDaemonStartup(child) {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let listening = null
    let pairCode = null
    const timer = setTimeout(() => {
      reject(new Error(`Daemon smoke timed out.\nstdout: ${stdout}\nstderr: ${stderr}`))
    }, 15_000)
    const onData = (chunk) => {
      stdout += chunk.toString('utf8')
      for (const line of stdout.split('\n')) {
        if (!line.trim().startsWith('{')) continue
        try {
          const parsed = JSON.parse(line)
          if (parsed.event === 'listening') listening = parsed
          if (parsed.event === 'pairing_code') pairCode = parsed.code
          if (listening && pairCode) {
            clearTimeout(timer)
            child.stdout.off('data', onData)
            resolve({ ...listening, pairCode })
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
  first = spawn(
    process.execPath,
    ['out/daemon/index.js', '--port', '0', '--control-enabled', '--print-pair-code'],
    {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )
  const started = await waitForDaemonStartup(first)
  const lockPath = path.join(dataDir, 'daemon.lock')
  if (!existsSync(lockPath)) {
    throw new Error(`Expected daemon.lock to exist at ${lockPath}`)
  }

  // Default renderer UI serves built full workbench on `/` and hashed assets on `/assets/*`.
  const shellRes = await fetch(`${started.endpoint}/`)
  const shellHtml = await shellRes.text()
  if (shellRes.status !== 200 || !shellRes.headers.get('content-type')?.includes('text/html')) {
    throw new Error(`Expected 200 text/html on /, got ${shellRes.status}`)
  }
  if (!shellHtml.includes('<title>Coca</title>')) {
    throw new Error('Expected Coca title in default renderer index.html')
  }
  const manifestRes = await fetch(`${started.endpoint}/manifest.webmanifest`)
  if (manifestRes.status !== 200) {
    throw new Error(`Expected 200 on /manifest.webmanifest, got ${manifestRes.status}`)
  }
  const manifestJson = await manifestRes.json()
  if (manifestJson?.name !== 'Coca') {
    throw new Error(`Expected Coca manifest name, got ${JSON.stringify(manifestJson?.name)}`)
  }
  const faviconRes = await fetch(`${started.endpoint}/favicon.svg`)
  if (
    faviconRes.status !== 200 ||
    !faviconRes.headers.get('content-type')?.includes('image/svg+xml')
  ) {
    throw new Error(
      `Expected 200 image/svg+xml on /favicon.svg, got ${faviconRes.status} (${faviconRes.headers.get('content-type')})`
    )
  }
  for (const iconRoute of ['/apple-touch-icon.png', '/icon-192.png', '/icon-512.png']) {
    const iconRes = await fetch(`${started.endpoint}${iconRoute}`)
    if (iconRes.status !== 200 || iconRes.headers.get('content-type') !== 'image/png') {
      throw new Error(
        `Expected 200 image/png on ${iconRoute}, got ${iconRes.status} (${iconRes.headers.get('content-type')})`
      )
    }
  }
  const assetMatch = /\.?(\/assets\/[A-Za-z0-9._-]+\.js)/.exec(shellHtml)
  if (!assetMatch) {
    throw new Error(`Expected hashed JS asset link in renderer index.html:\n${shellHtml}`)
  }
  const assetRes = await fetch(`${started.endpoint}${assetMatch[1]}`)
  if (assetRes.status !== 200) {
    throw new Error(`Expected 200 on ${assetMatch[1]}, got ${assetRes.status}`)
  }

  // Pair using startup code and verify workspaces/models + unregistered cwd rejection.
  const pairRes = await fetch(`${started.endpoint}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: started.endpoint },
    body: JSON.stringify({ code: started.pairCode, name: 'Smoke' }),
  })
  if (pairRes.status !== 200) {
    throw new Error(`Expected 200 on /api/pair, got ${pairRes.status}`)
  }
  const { deviceToken } = await pairRes.json()
  const authHeaders = {
    authorization: `Bearer ${deviceToken}`,
    'content-type': 'application/json',
    origin: started.endpoint,
  }
  for (const method of ['workspaces.list', 'models.list']) {
    const r = await fetch(`${started.endpoint}/api/rpc/${method}`, {
      method: 'POST',
      headers: authHeaders,
      body: '{}',
    })
    if (r.status !== 200) throw new Error(`Expected 200 on /api/rpc/${method}, got ${r.status}`)
  }
  const infoRes = await fetch(`${started.endpoint}/api/rpc/app.info`, {
    method: 'POST',
    headers: authHeaders,
    body: '{}',
  })
  const infoJson = await infoRes.json()
  if (infoRes.status !== 200 || infoJson.ok !== true) {
    throw new Error(`Expected 200 ok:true on /api/rpc/app.info, got ${infoRes.status}`)
  }
  const denyCreate = await fetch(`${started.endpoint}/api/rpc/sessions.create`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ cwd: os.tmpdir() }),
  })
  if (denyCreate.status !== 403) {
    throw new Error(`Expected 403 for unregistered cwd, got ${denyCreate.status}`)
  }

  // Legacy REST routes are removed and return 501.
  const legacyRes = await fetch(`${started.endpoint}/api/events`, { headers: authHeaders })
  if (legacyRes.status !== 501) {
    throw new Error(`Expected 501 on removed /api/events, got ${legacyRes.status}`)
  }

  // Multiplexed /api/v1/events streams initial gate_update/control_update frame across chunks.
  const sseAc = new AbortController()
  const sseTimer = setTimeout(() => sseAc.abort(new Error('SSE smoke timed out after 5s')), 5_000)
  try {
    const sseRes = await fetch(`${started.endpoint}/api/v1/events`, {
      headers: { authorization: authHeaders.authorization },
      signal: sseAc.signal,
    })
    if (
      sseRes.status !== 200 ||
      !sseRes.headers.get('content-type')?.includes('text/event-stream')
    ) {
      throw new Error(`Expected 200 text/event-stream on /api/v1/events, got ${sseRes.status}`)
    }
    const sseReader = sseRes.body?.getReader()
    if (!sseReader) throw new Error('Expected readable body on /api/v1/events')
    const decoder = new TextDecoder()
    let sseBuf = ''
    while (
      !/(?:^|\r?\n)event: (?:gate_update|control_update)\r?\n[\s\S]*?\r?\n\r?\n/.test(sseBuf)
    ) {
      const { value, done } = await sseReader.read()
      if (done) {
        throw new Error(`SSE stream closed before initial frame on /api/v1/events: ${sseBuf}`)
      }
      sseBuf += decoder.decode(value, { stream: true })
    }
  } finally {
    clearTimeout(sseTimer)
    sseAc.abort()
  }

  // On POSIX, SIGUSR2 mints a fresh pairing code without touching Node inspector (SIGUSR1).
  if (process.platform !== 'win32') {
    const nextPair = new Promise((resolve, reject) => {
      let buf = ''
      const timer = setTimeout(() => reject(new Error(`SIGUSR2 pairing timed out: ${buf}`)), 5000)
      const onChunk = (chunk) => {
        buf += chunk.toString('utf8')
        for (const line of buf.split('\n')) {
          if (!line.trim().startsWith('{')) continue
          try {
            const parsed = JSON.parse(line)
            if (parsed.event === 'pairing_code') {
              clearTimeout(timer)
              first.stdout.off('data', onChunk)
              resolve(parsed.code)
              return
            }
          } catch {
            // Wait for full JSON line.
          }
        }
      }
      first.stdout.on('data', onChunk)
    })
    first.kill('SIGUSR2')
    const freshCode = await nextPair
    if (!/^\d{6}$/.test(freshCode)) {
      throw new Error(`Expected 6-digit SIGUSR2 pairing code, got ${freshCode}`)
    }
  }

  // Auth-before-body: unauthenticated oversized POST must return 401, not 413/500.
  const res = await fetch(`${started.endpoint}/api/rpc/sessions.prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: started.endpoint },
    body: JSON.stringify({ conversationId: 1, text: 'x'.repeat(80 * 1024), requestId: 'smoke-1' }),
  })
  if (res.status !== 401) {
    throw new Error(`Expected 401 for unauthenticated POST, got ${res.status}`)
  }

  // Single-writer lock: second daemon targeting same COCA_DATA_DIR must exit non-zero.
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
