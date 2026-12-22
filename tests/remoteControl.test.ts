import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import type { SidecarCommand } from '../electron/pi/hostProtocol'
import { RemoteServerHarness } from './helpers/remoteServerHarness'
import type { SessionState } from '../electron/session/sessionAuth'
import type { SessionIndexStore } from '../electron/session/sessionIndex'

let activeHost: RemoteServerHarness | null = null
let activeDb: SqliteDatabase | null = null

afterEach(async () => {
  await activeHost?.disable()
  activeHost = null
  await activeDb?.close()
  activeDb = null
})

async function bootRemote(options: { hasSession: boolean; sidecarConnected?: boolean }) {
  const db = await openNodeSqliteDatabase(':memory:')
  activeDb = db
  const commands: SidecarCommand[] = []
  const auditLines: string[] = []
  let connected = options.sidecarConnected ?? true
  let activeSession: SessionState | null = options.hasSession
    ? ({ cwd: '/tmp/ws', sessionId: 's1' } as SessionState)
    : null

  const host = new RemoteServerHarness({
    sessionIndex: () => ({ database: db }) as unknown as SessionIndexStore,
    sessionAuth: {
      getAgentDir: () => '/nonexistent-agent-dir',
      getSessionState: () => activeSession,
      getSessionIndex: () => null,
      activeWorkspacePath: () => activeSession?.cwd ?? null,
    },
    port: 0,
    dispatchCommand: (cmd) => {
      if (!connected) return false
      commands.push(cmd)
      return true
    },
    onAudit: (line) => auditLines.push(line),
  })
  activeHost = host

  const { port } = await host.enable()
  const base = `http://127.0.0.1:${port}`
  const { code } = host.beginPairing()
  const pairRes = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ code, name: 'Pixel 9' }),
  })
  const { deviceToken } = (await pairRes.json()) as { deviceToken: string }
  return {
    host,
    base,
    token: deviceToken,
    commands,
    auditLines,
    setSession: (next: SessionState | null) => {
      activeSession = next
    },
  }
}

describe('Phase 9.4 remote prompt/steer/follow-up/abort controls', () => {
  it('defaults controlEnabled to OFF, fails closed with 403, and resets OFF after disable', async () => {
    const env = await bootRemote({ hasSession: true })
    expect(env.host.status().controlEnabled).toBe(false)

    const cap = await fetch(`${env.base}/api/capabilities`, {
      headers: { authorization: `Bearer ${env.token}` },
    })
    expect(cap.status).toBe(200)
    expect(await cap.json()).toEqual({
      controlEnabled: false,
      hasActiveSession: true,
      browserAvailable: false,
    })

    // Unauthenticated callers must see 401 even when control is OFF (never leak toggle state).
    const unauthOff = await fetch(`${env.base}/api/session/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: env.base },
      body: JSON.stringify({ text: 'probe' }),
    })
    expect(unauthOff.status).toBe(401)

    for (const [route, payload] of [
      ['/api/session/prompt', { text: 'hello' }],
      ['/api/session/steer', { text: 'focus' }],
      ['/api/session/follow-up', { text: 'after' }],
      ['/api/session/abort', {}],
    ] as const) {
      const res = await fetch(`${env.base}${route}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: env.base,
          authorization: `Bearer ${env.token}`,
        },
        body: JSON.stringify(payload),
      })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'remote_control_disabled' })
    }
    expect(env.commands).toEqual([])

    env.host.setControlEnabled(true)
    expect(env.host.status().controlEnabled).toBe(true)

    await env.host.disable()
    await env.host.enable()
    expect(env.host.status().controlEnabled).toBe(false)
  })

  it('enforces auth, CSRF origin, strict Zod body, and active-session requirement', async () => {
    const env = await bootRemote({ hasSession: false })
    env.host.setControlEnabled(true)

    const badOrigin = await fetch(`${env.base}/api/session/prompt`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://evil.example',
        authorization: `Bearer ${env.token}`,
      },
      body: JSON.stringify({ text: 'hi' }),
    })
    expect(badOrigin.status).toBe(403)

    const noAuth = await fetch(`${env.base}/api/session/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: env.base },
      body: JSON.stringify({ text: 'hi' }),
    })
    expect(noAuth.status).toBe(401)

    const badBody = await fetch(`${env.base}/api/session/prompt`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: env.base,
        authorization: `Bearer ${env.token}`,
      },
      body: JSON.stringify({ text: '   ' }),
    })
    expect(badBody.status).toBe(400)

    const badAbort = await fetch(`${env.base}/api/session/abort`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: env.base,
        authorization: `Bearer ${env.token}`,
      },
      body: JSON.stringify({ force: true }),
    })
    expect(badAbort.status).toBe(400)

    const noSession = await fetch(`${env.base}/api/session/prompt`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: env.base,
        authorization: `Bearer ${env.token}`,
      },
      body: JSON.stringify({ text: 'hello' }),
    })
    expect(noSession.status).toBe(409)
    expect(await noSession.json()).toEqual({ error: 'no_active_session' })
    expect(env.commands).toEqual([])
  })

  it('dispatches prompt, steer, follow-up, and abort with sanitized audit logs', async () => {
    const env = await bootRemote({ hasSession: true })
    env.host.setControlEnabled(true)

    const headers = {
      'content-type': 'application/json',
      origin: env.base,
      authorization: `Bearer ${env.token}`,
    }

    const r1 = await fetch(`${env.base}/api/session/prompt`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'SECRET_PROMPT_TEXT' }),
    })
    const r2 = await fetch(`${env.base}/api/session/steer`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'check tests' }),
    })
    const r3 = await fetch(`${env.base}/api/session/follow-up`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'summarize' }),
    })
    const r4 = await fetch(`${env.base}/api/session/abort`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    })

    expect([r1.status, r2.status, r3.status, r4.status]).toEqual([200, 200, 200, 200])
    expect(env.commands).toEqual([
      { type: 'prompt', text: 'SECRET_PROMPT_TEXT', requestId: expect.any(String) },
      { type: 'steer', text: 'check tests', requestId: expect.any(String) },
      { type: 'follow_up', text: 'summarize', requestId: expect.any(String) },
      { type: 'abort' },
    ])
    expect(env.auditLines).toHaveLength(4)
    expect(env.auditLines.join('\n')).not.toContain('SECRET_PROMPT_TEXT')
    expect(env.auditLines[0]).toMatch(/^\[openpi:remote\] prompt from device #\d+$/)
    expect(env.auditLines[3]).toMatch(/^\[openpi:remote\] abort from device #\d+$/)
  })

  it('returns 503 sidecar_unavailable without audit log when sidecar is disconnected', async () => {
    const env = await bootRemote({ hasSession: true, sidecarConnected: false })
    env.host.setControlEnabled(true)

    const headers = {
      'content-type': 'application/json',
      origin: env.base,
      authorization: `Bearer ${env.token}`,
    }
    const promptRes = await fetch(`${env.base}/api/session/prompt`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'hello' }),
    })
    const abortRes = await fetch(`${env.base}/api/session/abort`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    })
    expect(promptRes.status).toBe(503)
    expect(await promptRes.json()).toEqual({ error: 'sidecar_unavailable' })
    expect(abortRes.status).toBe(503)
    expect(await abortRes.json()).toEqual({ error: 'sidecar_unavailable' })
    expect(env.commands).toEqual([])
    expect(env.auditLines).toEqual([])
  })

  it('emits control_update SSE frames on attach, toggle, and session-ready notifications', async () => {
    const env = await bootRemote({ hasSession: false })
    const controller = new AbortController()
    const streamRes = await fetch(`${env.base}/api/events`, {
      headers: { authorization: `Bearer ${env.token}` },
      signal: controller.signal,
    })
    const reader = streamRes.body?.getReader()
    expect(reader).toBeDefined()

    const decoder = new TextDecoder()
    let buffer = ''
    const readUntil = async (needle: string): Promise<void> => {
      while (!buffer.includes(needle)) {
        const chunk = await reader?.read()
        if (!chunk || chunk.done) break
        buffer += decoder.decode(chunk.value, { stream: true })
      }
    }

    await readUntil('event: control_update')
    expect(buffer).toContain('"controlEnabled":false,"hasActiveSession":false')

    env.host.setControlEnabled(true)
    await readUntil('"controlEnabled":true,"hasActiveSession":false')

    env.setSession({ cwd: '/tmp/ws', sessionId: 's2' } as SessionState)
    env.host.notifyCapabilities()
    await readUntil('"controlEnabled":true,"hasActiveSession":true')
    expect(buffer).toContain('"controlEnabled":true,"hasActiveSession":true')

    controller.abort()
  })
})
