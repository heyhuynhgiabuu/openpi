import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Api, Model } from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createConversationCreateLimiter } from '../server/remote/daemonHandlers'
import {
  createBackgroundConversation,
  type BackgroundOpsDeps,
} from '../server/session/durableBackgroundOps'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('createConversationCreateLimiter', () => {
  it('caps creation at 10 per device per minute and restores quota after window expiry', () => {
    let now = 1_000_000
    const limiter = createConversationCreateLimiter(() => now)

    for (let i = 0; i < 10; i++) expect(limiter.tryAcquire(1)).toBe(true)
    expect(limiter.tryAcquire(1)).toBe(false)

    now += 60_001
    expect(limiter.tryAcquire(1)).toBe(true)
  })

  it('caps creation at 30 globally across multiple devices within one window', () => {
    const limiter = createConversationCreateLimiter(() => 10_000)

    for (let deviceId = 1; deviceId <= 3; deviceId++) {
      for (let i = 0; i < 10; i++) expect(limiter.tryAcquire(deviceId)).toBe(true)
    }
    expect(limiter.tryAcquire(4)).toBe(false)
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
