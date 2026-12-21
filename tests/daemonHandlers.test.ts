import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Api, Model } from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDaemonApiHandlers, type DaemonApiDeps } from '../electron/remote/daemonHandlers'
import type { RemoteRequestContext } from '../electron/remote/server'
import {
  createBackgroundConversation,
  type BackgroundOpsDeps,
} from '../electron/session/durableBackgroundOps'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function makeDaemonDeps(overrides: Partial<DaemonApiDeps> = {}): {
  deps: DaemonApiDeps
  createConversation: ReturnType<typeof vi.fn>
} {
  let nextId = 1
  const createConversation = vi.fn(async (input: { cwd: string }) => {
    const id = nextId++
    return {
      conversationId: id,
      sessionPath: `durable://${id}`,
      cwd: input.cwd,
      model: { provider: 'anthropic', modelId: 'claude-sonnet-4' },
      thinkingLevel: 'off' as const,
    }
  })
  const deps: DaemonApiDeps = {
    isControlEnabled: () => true,
    listWorkspaces: async () => [],
    listModels: async () => [],
    listProviders: async () => [],
    createConversation,
    setConversationModel: async (input) => ({
      ok: true,
      model: { provider: input.provider, modelId: input.modelId },
      thinkingLevel: 'off',
    }),
    ...overrides,
  }
  return { deps, createConversation }
}

function makeCreateContext(deviceId: number): RemoteRequestContext {
  return {
    params: {},
    body: { cwd: '/tmp/workspace' },
    deviceId,
  }
}

describe('daemonHandlers POST /api/conversations rate limit', () => {
  it('caps creation at 10 per device per minute and restores quota after window expiry', async () => {
    let now = 1_000_000
    const { deps, createConversation } = makeDaemonDeps()
    const handlers = createDaemonApiHandlers(deps, () => now)

    for (let i = 0; i < 10; i++) {
      const result = await handlers.createConversation(makeCreateContext(1))
      expect(result).toMatchObject({ conversationId: i + 1 })
    }
    const blocked = await handlers.createConversation(makeCreateContext(1))
    expect(blocked).toEqual({ status: 429, body: { error: 'rate_limited' } })
    expect(createConversation).toHaveBeenCalledTimes(10)

    now += 60_001
    const restored = await handlers.createConversation(makeCreateContext(1))
    expect(restored).toMatchObject({ conversationId: 11 })
    expect(createConversation).toHaveBeenCalledTimes(11)
  })

  it('enforces the per-device cap synchronously across concurrent bursts', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    const createConversation = vi.fn(async (input: { cwd: string }) => {
      const id = ++calls
      await gate
      return {
        conversationId: id,
        sessionPath: `durable://${id}`,
        cwd: input.cwd,
        model: { provider: 'anthropic', modelId: 'claude-sonnet-4' },
        thinkingLevel: 'off' as const,
      }
    })
    const { deps } = makeDaemonDeps({ createConversation })
    const handlers = createDaemonApiHandlers(deps, () => 5_000)

    const pending = Promise.all(
      Array.from({ length: 12 }, () => handlers.createConversation(makeCreateContext(7)))
    )
    await Promise.resolve()
    release()
    const results = await pending

    expect(createConversation).toHaveBeenCalledTimes(10)
    const rateLimited = results.filter(
      (entry) =>
        typeof entry === 'object' && entry !== null && 'status' in entry && entry.status === 429
    )
    expect(rateLimited).toHaveLength(2)
  })

  it('caps creation at 30 globally across multiple devices within one window', async () => {
    const { deps, createConversation } = makeDaemonDeps()
    const handlers = createDaemonApiHandlers(deps, () => 10_000)

    for (let deviceId = 1; deviceId <= 3; deviceId++) {
      for (let i = 0; i < 10; i++) {
        const result = await handlers.createConversation(makeCreateContext(deviceId))
        expect(result).toHaveProperty('conversationId')
      }
    }
    const blocked = await handlers.createConversation(makeCreateContext(4))
    expect(blocked).toEqual({ status: 429, body: { error: 'rate_limited' } })
    expect(createConversation).toHaveBeenCalledTimes(30)
  })

  it('checks controlEnabled and schema validation before consuming rate-limit quota', async () => {
    let enabled = false
    const { deps } = makeDaemonDeps({ isControlEnabled: () => enabled })
    const handlers = createDaemonApiHandlers(deps, () => 1_000)

    expect(await handlers.createConversation(makeCreateContext(1))).toEqual({
      status: 403,
      body: { error: 'remote_control_disabled' },
    })
    enabled = true
    expect(
      await handlers.createConversation({ params: {}, body: { cwd: '' }, deviceId: 1 })
    ).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    })
    for (let i = 0; i < 10; i++) {
      const result = await handlers.createConversation(makeCreateContext(1))
      expect(result).toHaveProperty('conversationId')
    }
  })
})

describe('createBackgroundConversation default thinking level', () => {
  it('honors saved defaultThinkingLevel when explicit model has no per-model override', async () => {
    const agentDir = mkdtempSync(path.join(os.tmpdir(), 'openpi-bg-ops-'))
    tempDirs.push(agentDir)
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ defaultThinkingLevel: 'high' })
    )

    const fakeModel: Model<Api> = {
      id: 'claude-sonnet-4',
      name: 'Claude Sonnet 4',
      api: 'anthropic-messages',
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      reasoning: true,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200_000,
      maxTokens: 16_384,
    }
    const createConversation = vi.fn(async () => ({ conversationId: 42 }))
    const upsertDurableSession = vi.fn(async () => {})
    const deps = {
      getHarness: async () => ({ createConversation }),
      getModelsRuntime: async () => ({
        models: { getModel: () => fakeModel },
      }),
      sessionIndex: {
        isWorkspaceTrusted: () => false,
        upsertDurableSession,
      },
      getAgentDir: () => agentDir,
      assertOpen: () => {},
    } as unknown as BackgroundOpsDeps

    const created = await createBackgroundConversation(deps, {
      cwd: agentDir,
      model: { provider: 'anthropic', modelId: 'claude-sonnet-4' },
    })
    expect(created.thinkingLevel).toBe('high')
    expect(createConversation).toHaveBeenCalledWith({
      cwd: agentDir,
      model: { provider: 'anthropic', modelId: 'claude-sonnet-4' },
      thinkingLevel: 'high',
    })
    expect(upsertDurableSession).toHaveBeenCalledTimes(1)
  })
})
