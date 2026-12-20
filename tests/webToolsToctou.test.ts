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
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { createDurableWebToolsWiring } from '../electron/pi/durable/webTools'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'
import { openPermissionStore } from '../electron/services/permissionStore'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { WebSearchStore } from '../electron/services/webSearchStore'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function makeFakeCipher(): CredentialCipher {
  return {
    isAvailable: async () => true,
    encrypt: async (text) => Buffer.from(text, 'utf8'),
    decrypt: async (buf) => buf.toString('utf8'),
  }
}

function makeMemoryPrefs() {
  const prefs = new Map<string, string>()
  return {
    getPref: (k: string) => prefs.get(k) ?? null,
    setPref: (k: string, v: string | null) => {
      if (v === null) prefs.delete(k)
      else prefs.set(k, v)
    },
  }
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

describe('openpi.web TOCTOU & recovery guards', () => {
  it('re-parks on Strict provider swap, rejects Window B swap, and enforces hard rules on direct searchWeb recovery', async () => {
    const dir = makeTempDir('openpi-web-toctou-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    const index = await SessionIndexStore.open(unified.db)
    const permStore = await openPermissionStore(unified.db, index)
    await permStore.setDefaultMode('local', 'strict')
    const searchStore = await WebSearchStore.open(unified.db, makeFakeCipher(), makeMemoryPrefs())
    await searchStore.saveConfig({ provider: 'brave', apiKey: 'brave-k' })

    const runSearch = vi.fn(async (cfg: { provider: string }) => `ran:${cfg.provider}`)
    let egressOn = false
    const faux = fauxProvider()
    const toolResults: string[] = []
    faux.setResponses([
      () =>
        fauxAssistantMessage(
          [fauxToolCall('web_search', { query: 'hello' }, { id: 'ws-toctou-1' })],
          { stopReason: 'toolUse' }
        ),
      (ctx) => {
        collectToolResults(ctx.messages, toolResults)
        return fauxAssistantMessage([fauxText('toctou done')])
      },
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

    const gateMessages: string[] = []
    const harness = await openMultiDurableHarness({
      storage: unified.storage,
      models,
      permissionStore: permStore,
      sandbox: 'off',
      useLocalDaemon: false,
      webTools: createDurableWebToolsWiring({
        webSearchStore: searchStore,
        permissionStore: permStore,
        isSandboxNetworkEgressEnabled: () => egressOn,
        runSearch,
      }),
      onUiGateOpened: (gate) => {
        gateMessages.push(gate.request.method === 'confirm' ? (gate.request.message ?? '') : '')
        if (gateMessages.length === 1) {
          void searchStore
            .saveConfig({ provider: 'tavily', apiKey: 'tavily-k' })
            .then(() => harness.resolveUiGate({ id: gate.gateId, confirmed: true }))
          return
        }
        void harness.resolveUiGate({ id: gate.gateId, confirmed: true })
      },
    })

    try {
      const conv = await harness.createConversation({ cwd: dir, model: modelRef })
      await harness.prompt(conv.conversationId, 'search swap', 'req-toctou-1')
      await harness.waitIdle()
      expect(gateMessages.length).toBe(2)
      expect(gateMessages[0]).toContain('api.search.brave.com')
      expect(gateMessages[1]).toContain('api.tavily.com')
      expect(runSearch).toHaveBeenCalledTimes(1)
      expect(toolResults.join('\n')).toContain('ran:tavily')
    } finally {
      await harness.close()
    }

    const swapSpy = vi.spyOn(searchStore, 'resolveActiveConfig').mockResolvedValueOnce({
      provider: 'brave',
      host: 'api.search.brave.com',
      port: 443,
      apiKey: 'brave-k',
      searxngUrl: null,
    })
    const wiring = createDurableWebToolsWiring({
      webSearchStore: searchStore,
      permissionStore: permStore,
      isSandboxNetworkEgressEnabled: () => egressOn,
      runSearch,
    })
    wiring.onSearchApproved?.(1, 'c-1', { provider: 'tavily', host: 'api.tavily.com', port: 443 })
    await expect(wiring.searchWeb?.('q', { conversationId: 1, callId: 'c-1' })).rejects.toThrow(
      /changed after approval/i
    )
    swapSpy.mockRestore()

    egressOn = true
    await expect(
      wiring.searchWeb?.('q', { conversationId: 2, callId: 'recovery-call' })
    ).rejects.toThrow(/Network Egress/i)
    expect(runSearch).toHaveBeenCalledTimes(1)
    await unified.close()
  })
})
