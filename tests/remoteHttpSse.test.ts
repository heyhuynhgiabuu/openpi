import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RemoteAuth } from '../electron/remote/auth'
import { RemoteDeviceStore } from '../electron/remote/devices'
import { GateRegistry } from '../electron/remote/gates'
import { createRemoteHandlers } from '../electron/remote/handlers'
import { startRemoteServer, type RunningRemoteServer } from '../electron/remote/server'
import { SseHub } from '../electron/remote/sse'

let tmpDir = ''
let db: SqliteDatabase
let registry: GateRegistry
let hub: SseHub
let server: RunningRemoteServer
let base = ''
let token = ''

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-remote-sse-'))
  db = await openNodeSqliteDatabase(':memory:')
  const store = await RemoteDeviceStore.open(db)
  const auth = new RemoteAuth(store)
  registry = new GateRegistry()
  hub = new SseHub(registry)
  hub.start()
  const handlers = createRemoteHandlers({
    auth: {
      getAgentDir: () => tmpDir,
      getSessionState: () => null,
      getSessionIndex: () => null,
      activeWorkspacePath: () => null,
    },
    sessionIndex: () => null,
    registry,
  })
  server = await startRemoteServer({ auth, handlers, port: 0, hub })
  base = `http://127.0.0.1:${server.port}`
  const { code } = auth.beginPairing()
  const pairRes = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ code, name: 'SSE Client' }),
  })
  token = ((await pairRes.json()) as { deviceToken: string }).deviceToken
})

afterAll(async () => {
  hub.stop()
  await server.stop()
  db.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('remote SSE stream', () => {
  it('streams gate_update and session events to a paired client', async () => {
    const response = await fetch(`${base}/api/events`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const reader = response.body?.getReader()
    const decoder = new TextDecoder()
    registry.open({ kind: 'confirm', title: 'gate', summary: 's', ttlMs: 60_000 })
    hub.onSessionEvent({ type: 'agent_start' })
    hub.onSessionEvent({ type: 'agent_end' })
    const deadline = Date.now() + 2000
    let text = ''
    while (Date.now() < deadline && !text.includes('agent_end')) {
      const chunk = await reader?.read()
      if (!chunk || chunk.done) break
      text += decoder.decode(chunk.value)
    }
    expect(text).toContain('event: gate_update')
    expect(text).toContain('event: agent_start')
    expect(text).toContain('event: agent_end')
    await reader?.cancel()
  })

  it('requires the bearer token like every other route', async () => {
    expect((await fetch(`${base}/api/events`)).status).toBe(401)
  })
})
