import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { openPermissionStore } from '../electron/services/permissionStore'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function createDeferred<T>() {
  let resolveFn: ((value: T) => void) | undefined
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve
  })
  return { promise, resolve: (value: T) => resolveFn?.(value) }
}

function activeToolNames(
  messages: readonly {
    role: string
    toolsAdded?: readonly { name: string }[]
    toolsRemoved?: readonly { name: string }[]
  }[]
): string[] {
  const active = new Set<string>()
  for (const msg of messages) {
    if (msg.role !== 'system') continue
    for (const r of msg.toolsRemoved ?? []) active.delete(r.name)
    for (const a of msg.toolsAdded ?? []) active.add(a.name)
  }
  return [...active]
}

function collectToolResults(
  messages: readonly {
    role: string
    content?: string | readonly { type: string; text?: string }[]
  }[],
  out: string[]
): void {
  for (const msg of messages) {
    if (msg.role !== 'toolResult' || !Array.isArray(msg.content)) continue
    for (const block of msg.content) {
      if (block.type === 'text' && block.text) out.push(block.text)
    }
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('openpi.web harness live reload', () => {
  it('registers web_fetch always, toggles web_search live, and persists local host grants', async () => {
    const dir = makeTempDir('openpi-web-harness-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    let searchConfigured = false
    const faux = fauxProvider()
    const offeredToolsPerTurn: string[][] = []
    const toolResultTexts: string[] = []
    faux.setResponses([
      (ctx) => {
        offeredToolsPerTurn.push(activeToolNames(ctx.messages))
        return fauxAssistantMessage(
          [
            fauxToolCall(
              'web_fetch',
              { url: 'https://docs.example.com/hello' },
              { id: 'wf-live-1' }
            ),
          ],
          { stopReason: 'toolUse' }
        )
      },
      (ctx) => {
        offeredToolsPerTurn.push(activeToolNames(ctx.messages))
        collectToolResults(ctx.messages, toolResultTexts)
        return fauxAssistantMessage([fauxText('fetched done')])
      },
      (ctx) => {
        offeredToolsPerTurn.push(activeToolNames(ctx.messages))
        return fauxAssistantMessage(
          [fauxToolCall('web_search', { query: 'pi durable' }, { id: 'ws-live-1' })],
          { stopReason: 'toolUse' }
        )
      },
      (ctx) => {
        offeredToolsPerTurn.push(activeToolNames(ctx.messages))
        collectToolResults(ctx.messages, toolResultTexts)
        return fauxAssistantMessage([fauxText('search on done')])
      },
      (ctx) => {
        offeredToolsPerTurn.push(activeToolNames(ctx.messages))
        return fauxAssistantMessage([fauxText('search off done')])
      },
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }
    const index = await SessionIndexStore.open(unified.db)
    const store = await openPermissionStore(unified.db, index)

    const harness = await openMultiDurableHarness({
      storage: unified.storage,
      models,
      permissionStore: store,
      sandbox: 'off',
      useLocalDaemon: false,
      webTools: {
        isSearchConfigured: () => searchConfigured,
        getSearchTarget: () =>
          searchConfigured ? { provider: 'brave', host: 'api.search.brave.com', port: 443 } : null,
        fetchUrl: async (url) => `fetched:${url}`,
        searchWeb: async (q) => `searched:${q}`,
      },
      onUiGateOpened: (gate) => {
        void harness.resolveUiGate({
          id: gate.gateId,
          confirmed: true,
          remember: true,
          rememberScope: 'always',
        })
      },
    })

    try {
      const conv = await harness.createConversation({ cwd: dir, model: modelRef })
      await harness.prompt(conv.conversationId, 'check docs', 'req-web-1')
      await harness.waitIdle()

      expect(offeredToolsPerTurn[0]).toContain('web_fetch')
      expect(offeredToolsPerTurn[0]).not.toContain('web_search')
      expect(toolResultTexts).toContain('fetched:https://docs.example.com/hello')
      expect(
        store
          .listRules('local')
          .some(
            (r) =>
              r.category === 'network_host' &&
              r.pattern === 'docs.example.com' &&
              r.action === 'allow'
          )
      ).toBe(true)

      searchConfigured = true
      await harness.reloadWebTools()
      await harness.prompt(conv.conversationId, 'now search', 'req-web-2')
      await harness.waitIdle()
      expect(offeredToolsPerTurn.at(-1)).toContain('web_search')
      expect(toolResultTexts).toContain('searched:pi durable')

      searchConfigured = false
      await harness.reloadWebTools()
      await harness.prompt(conv.conversationId, 'search disabled', 'req-web-3')
      await harness.waitIdle()
      expect(offeredToolsPerTurn.at(-1)).not.toContain('web_search')
      expect(offeredToolsPerTurn.at(-1)).toContain('web_fetch')
    } finally {
      await harness.close()
      await unified.close()
    }
  })

  it('drops stale concurrent reloadWebTools results without definite-assignment assertions', async () => {
    const dir = makeTempDir('openpi-web-reload-race-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    const first = createDeferred<boolean>()
    const second = createDeferred<boolean>()
    let callIdx = 0
    const faux = fauxProvider()
    const offeredToolsPerTurn: string[][] = []
    faux.setResponses([
      (ctx) => {
        offeredToolsPerTurn.push(activeToolNames(ctx.messages))
        return fauxAssistantMessage([fauxText('race checked')])
      },
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }
    const index = await SessionIndexStore.open(unified.db)
    const store = await openPermissionStore(unified.db, index)

    const harness = await openMultiDurableHarness({
      storage: unified.storage,
      models,
      permissionStore: store,
      sandbox: 'off',
      useLocalDaemon: false,
      webTools: {
        isSearchConfigured: () => {
          callIdx += 1
          if (callIdx === 1) return false
          return callIdx === 2 ? first.promise : second.promise
        },
        getSearchTarget: () => null,
        fetchUrl: async (url) => `fetched:${url}`,
        searchWeb: async (q) => `searched:${q}`,
      },
    })

    try {
      const conv = await harness.createConversation({ cwd: dir, model: modelRef })
      const p1 = harness.reloadWebTools()
      const p2 = harness.reloadWebTools()
      second.resolve(false)
      await p2
      first.resolve(true)
      await p1
      await harness.prompt(conv.conversationId, 'check tools', 'req-race-1')
      await harness.waitIdle()
      expect(offeredToolsPerTurn.at(-1)).toContain('web_fetch')
      expect(offeredToolsPerTurn.at(-1)).not.toContain('web_search')
    } finally {
      await harness.close()
      await unified.close()
    }
  })
})
