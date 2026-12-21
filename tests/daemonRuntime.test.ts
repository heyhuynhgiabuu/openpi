import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonLockConflictError } from '../daemon/lock'
import { startOpenPiDaemon, type RunningOpenPiDaemon } from '../daemon/runtime'

const state: { faux: ReturnType<typeof fauxProvider> | null } = vi.hoisted(() => ({ faux: null }))

vi.mock('../electron/session/durableMainLifecycle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/session/durableMainLifecycle')>()
  return {
    ...actual,
    openMainModelsRuntime: async () => {
      const faux = fauxProvider({ models: [{ id: 'faux-base', reasoning: false }] })
      state.faux = faux
      const models = createModels()
      models.setProvider(faux.provider)
      const primary = faux.getModel('faux-base')
      if (!primary) throw new Error('missing faux model')
      return {
        models,
        chooseModel: async () => ({
          provider: primary.provider,
          modelId: primary.id,
          model: primary,
        }),
        getProviders: async () => [],
        setApiKey: async () => undefined,
        removeApiKey: async () => undefined,
        reload: async () => undefined,
        diagnostics: () => [],
      }
    },
  }
})

const tempDirs: string[] = []
let activeDaemon: RunningOpenPiDaemon | null = null

function makeDataDir(): { dataDir: string; keyFile: string; wsDir: string } {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-daemon-rt-'))
  const wsDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-daemon-ws-')))
  tempDirs.push(dataDir, wsDir)
  const keyFile = path.join(dataDir, 'master.key')
  fs.writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
  if (process.platform !== 'win32') fs.chmodSync(keyFile, 0o600)
  return { dataDir, keyFile, wsDir }
}

afterEach(async () => {
  await activeDaemon?.stop()
  activeDaemon = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('daemon/runtime (in-process)', () => {
  it('enforces single-writer lock, pairs, streams per-conversation SSE, and deduplicates requestId in SQLite', async () => {
    const { dataDir, keyFile, wsDir } = makeDataDir()
    const firstDaemon = await startOpenPiDaemon({
      dataDir,
      port: 0,
      controlEnabled: true,
      allowedOrigins: ['https://ui.openpi.test'],
      trustProxy: true,
      env: { OPENPI_KEY_FILE: keyFile, HOME: dataDir },
    })
    activeDaemon = firstDaemon

    // Second daemon on same dataDir must fail closed with DaemonLockConflictError.
    await expect(
      startOpenPiDaemon({
        dataDir,
        port: 0,
        env: { OPENPI_KEY_FILE: keyFile, HOME: dataDir },
      })
    ).rejects.toThrow(DaemonLockConflictError)

    // Create an authorized durable session, then restart the daemon so the conversation
    // is completely cold (never attached via startSession on the restarted host).
    const ready = await firstDaemon.durableMainHost.startSession(wsDir)
    const convId = Number(ready.sessionFile?.replace('durable://', ''))
    expect(convId).toBeGreaterThan(0)
    await firstDaemon.stop()
    activeDaemon = null

    const daemon = await startOpenPiDaemon({
      dataDir,
      port: 0,
      controlEnabled: true,
      allowedOrigins: ['https://ui.openpi.test'],
      trustProxy: true,
      env: { OPENPI_KEY_FILE: keyFile, HOME: dataDir },
    })
    activeDaemon = daemon

    const base = `http://127.0.0.1:${daemon.port}`
    const { code } = daemon.auth.beginPairing()
    const pairRes = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://ui.openpi.test' },
      body: JSON.stringify({ code, name: 'Web UI' }),
    })
    expect(pairRes.status).toBe(200)
    const { deviceToken } = (await pairRes.json()) as { deviceToken: string }

    // Health and capabilities reflect --control-enabled accurately.
    const health = await fetch(`${base}/api/health`, {
      headers: { authorization: `Bearer ${deviceToken}` },
    })
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ ok: true, cipherSource: 'key_file' })

    const caps = await fetch(`${base}/api/capabilities`, {
      headers: { authorization: `Bearer ${deviceToken}` },
    })
    expect(caps.status).toBe(200)
    expect(await caps.json()).toEqual({
      controlEnabled: true,
      hasActiveSession: false,
      browserAvailable: false,
    })

    // Duplicate requestId submissions must create exactly one user entry in SQLite.
    state.faux?.setResponses([() => fauxAssistantMessage([fauxText('deduped reply')])])
    const submitOnce = () =>
      fetch(`${base}/api/conversations/${convId}/prompt`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://ui.openpi.test',
          authorization: `Bearer ${deviceToken}`,
        },
        body: JSON.stringify({ text: 'hello once', requestId: 'idem-req-1' }),
      })
    const first = await submitOnce()
    expect(first.status).toBe(200)
    const second = await submitOnce()
    expect(second.status).toBe(200)

    let userMessages: unknown[] = []
    await vi.waitFor(async () => {
      const page = await daemon.durableMainHost.getSessionHistoryPage(convId)
      userMessages = page.messages.filter((message) => message.role === 'user')
      expect(userMessages.length).toBeGreaterThanOrEqual(1)
    })
    expect(userMessages).toHaveLength(1)

    await vi.waitFor(async () => {
      const rows = await daemon.sessionIndex.listSessions({})
      const row = rows.find((item) => item.path === `durable://${convId}`)
      expect(row?.messageCount).toBeGreaterThanOrEqual(2)
    })

    // Pinned conversation SSE emits view_patch for this conversation.
    const ac = new AbortController()
    const sseRes = await fetch(`${base}/api/conversations/${convId}/events`, {
      headers: { authorization: `Bearer ${deviceToken}` },
      signal: ac.signal,
    })
    expect(sseRes.status).toBe(200)
    const reader = sseRes.body?.getReader()
    expect(reader).toBeDefined()
    if (!reader) return
    const decoder = new TextDecoder()
    let text = ''
    for (let i = 0; i < 6; i += 1) {
      const { value, done } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
      if (text.includes('event: view_patch')) break
    }
    ac.abort()
    expect(text).toContain('event: view_patch')

    await daemon.stop()
    activeDaemon = null
    expect(fs.existsSync(daemon.lock.lockPath)).toBe(false)
  })
})
