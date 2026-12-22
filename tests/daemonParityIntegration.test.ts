import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startOpenPiDaemon, type RunningOpenPiDaemon } from '../daemon/runtime'

vi.mock('../electron/session/durableMainLifecycle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/session/durableMainLifecycle')>()
  return {
    ...actual,
    openMainModelsRuntime: async () => {
      const faux = fauxProvider({ models: [{ id: 'faux-base', reasoning: false }] })
      faux.setResponses([fauxAssistantMessage([fauxText('side-answer-ok')])])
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
        getAvailableModels: async () => models.getAvailable(),
        getProviderStatuses: async () => [
          {
            id: 'anthropic',
            displayName: 'Anthropic',
            configured: false,
            modelCount: 1,
            authMethods: ['oauth'],
          },
        ],
        getProviders: async () => [],
        setApiKey: async () => undefined,
        removeApiKey: async () => undefined,
        loginOAuth: async (_providerId: string, interaction: { signal: AbortSignal }) =>
          new Promise<void>((_resolve, reject) => {
            interaction.signal.addEventListener('abort', () => reject(new Error('Login cancelled')))
          }),
        logout: async () => undefined,
        reload: async () => undefined,
        diagnostics: () => [],
      }
    },
  }
})

const tempDirs: string[] = []
let activeDaemon: RunningOpenPiDaemon | null = null

afterEach(async () => {
  await activeDaemon?.stop()
  activeDaemon = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

async function pairDevice(daemon: RunningOpenPiDaemon, name: string) {
  const base = `http://127.0.0.1:${daemon.port}`
  const { code } = daemon.auth.beginPairing()
  const res = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ code, name }),
  })
  expect(res.status).toBe(200)
  const { deviceToken } = (await res.json()) as { deviceToken: string }
  return {
    base,
    headers: {
      authorization: `Bearer ${deviceToken}`,
      origin: base,
      'content-type': 'application/json',
    },
  }
}

describe('daemon PR 3A live HTTP/RPC/SSE integration', () => {
  it('streams sideQuestion events over real global SSE and enforces single-owner provider login', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-p3a-data-'))
    const wsDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-p3a-ws-')))
    tempDirs.push(dataDir, wsDir)
    const keyFile = path.join(dataDir, 'master.key')
    fs.writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })

    activeDaemon = await startOpenPiDaemon({
      dataDir,
      host: '127.0.0.1',
      port: 0,
      keyFile,
      env: { ...process.env, HOME: dataDir, USERPROFILE: dataDir, OPENPI_KEY_FILE: keyFile },
      controlEnabled: true,
      controlSocket: false,
      uiMode: 'none',
      workspaces: [wsDir],
      log: () => undefined,
    })

    const devA = await pairDevice(activeDaemon, 'Device A')
    const devB = await pairDevice(activeDaemon, 'Device B')

    const callRpc = async (
      dev: { base: string; headers: Record<string, string> },
      method: string,
      body: Record<string, unknown> = {}
    ) => {
      const res = await fetch(`${dev.base}/api/rpc/${method}`, {
        method: 'POST',
        headers: dev.headers,
        body: JSON.stringify(body),
      })
      return { status: res.status, json: (await res.json()) as Record<string, unknown> }
    }

    expect((await callRpc(devA, 'diagnostics.getNetworkProxyStatus')).status).toBe(200)
    expect((await callRpc(devA, 'diagnostics.getBundle', { cwd: wsDir })).status).toBe(200)
    expect((await callRpc(devA, 'resources.listSkills', { cwd: wsDir })).status).toBe(200)
    expect((await callRpc(devA, 'app.getChangelog')).status).toBe(200)
    expect((await callRpc(devA, 'settings.getDefaultProjectTrust')).json).toEqual({
      ok: true,
      data: 'ask',
    })
    expect(
      (await callRpc(devA, 'settings.setDefaultProjectTrust', { defaultProjectTrust: 'never' }))
        .status
    ).toBe(200)

    // Without SSE, sideQuestion.ask and mcp.signIn return 409 sse_not_connected.
    expect(
      (await callRpc(devB, 'sideQuestion.ask', { requestId: 'r-no-sse', question: 'hi' })).status
    ).toBe(409)
    expect((await callRpc(devB, 'mcp.signIn', { name: 'docs' })).status).toBe(409)

    // Connect real global SSE stream for Device A.
    const abortSse = new AbortController()
    const sseRes = await fetch(`${devA.base}/api/events`, {
      headers: { authorization: devA.headers.authorization },
      signal: abortSse.signal,
    })
    expect(sseRes.status).toBe(200)
    const reader = sseRes.body?.getReader()
    if (!reader) throw new Error('missing SSE body reader')

    const decoder = new TextDecoder()
    let sseText = ''
    const waitForFrame = async (needle: string): Promise<void> => {
      const deadline = Date.now() + 5000
      while (!sseText.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for SSE frame: ${needle}`)
        const chunk = await reader.read()
        if (chunk.done) throw new Error('SSE stream closed early')
        sseText += decoder.decode(chunk.value, { stream: true })
      }
    }

    try {
      await waitForFrame('event: control_update')
      expect(
        (
          await callRpc(devA, 'sideQuestion.ask', {
            requestId: 'r-live',
            question: 'quick check',
            cwd: wsDir,
          })
        ).status
      ).toBe(200)
      await waitForFrame('event: side_question_event')
      await waitForFrame('side-answer-ok')

      // Provider login ownership across Device A and Device B.
      expect((await callRpc(devA, 'providers.login', { providerId: 'anthropic' })).status).toBe(200)
      expect((await callRpc(devB, 'providers.login', { providerId: 'anthropic' })).status).toBe(409)
      expect(
        (await callRpc(devA, 'providers.cancelLogin', { providerId: 'anthropic' })).status
      ).toBe(200)
    } finally {
      abortSse.abort()
      await reader.cancel().catch(() => undefined)
    }
  })
})
