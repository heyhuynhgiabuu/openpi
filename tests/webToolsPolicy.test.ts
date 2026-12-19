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
import { planUnifiedPolicy } from '../electron/pi/durable/policyEvaluation'
import {
  buildSubagentPolicyBounds,
  evaluateSubagentBounds,
} from '../electron/pi/durable/subagentPolicy'
import { decodeGrantMeta } from '../electron/pi/durable/uiGateRecords'
import { openPermissionStore } from '../electron/services/permissionStore'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('openpi.web policy, grants, subagents & live reload', () => {
  it('enforces local network_host rules even on remote conversations, sandbox_network_egress in YOLO, and Scoped/Strict rules', async () => {
    const dir = makeTempDir('openpi-web-policy-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)

      // 1. Remote SSH conversation: Scoped prompts with local web_host grant (never scope:'remote')
      const remoteScoped = await planUnifiedPolicy(
        {
          type: 'toolCall',
          id: 'wf-1',
          name: 'web_fetch',
          arguments: { url: 'https://raw.githubusercontent.com/org/repo/main/README.md' },
        },
        { workspacePath: '/remote/repo', isRemote: true, mode: 'scoped', permissionStore: store }
      )
      expect(remoteScoped.kind).toBe('gate')
      if (remoteScoped.kind === 'gate') {
        expect(remoteScoped.grantMeta).toEqual({
          kind: 'web_host',
          host: 'raw.githubusercontent.com',
          scope: 'local',
        })
        expect(decodeGrantMeta(JSON.stringify(remoteScoped.grantMeta))).toEqual(
          remoteScoped.grantMeta
        )
      }

      // 2. Local deny rule blocks BOTH local and remote conversations in YOLO mode
      await store.addRule({
        scope: 'local',
        category: 'network_host',
        action: 'deny',
        pattern: 'blocked.example.com',
      })
      const remoteDenied = await planUnifiedPolicy(
        {
          type: 'toolCall',
          id: 'wf-2',
          name: 'web_fetch',
          arguments: { url: 'https://blocked.example.com/x' },
        },
        { workspacePath: '/remote/repo', isRemote: true, mode: 'yolo', permissionStore: store }
      )
      expect(remoteDenied.kind).toBe('block')

      // 3. sandbox_network_egress blocks non-allowlisted web_fetch in YOLO, allows allowlisted,
      //    and does NOT block user-configured BYOK web_search unless explicitly denied.
      const egressBlocked = await planUnifiedPolicy(
        {
          type: 'toolCall',
          id: 'wf-3',
          name: 'web_fetch',
          arguments: { url: 'https://unlisted.example.org/doc' },
        },
        {
          workspacePath: dir,
          mode: 'yolo',
          permissionStore: store,
          isSandboxNetworkEgressEnabled: () => true,
        }
      )
      expect(egressBlocked.kind).toBe('block')
      expect(egressBlocked.kind === 'block' ? egressBlocked.reason : '').toContain('Network Egress')

      const egressAllowed = await planUnifiedPolicy(
        {
          type: 'toolCall',
          id: 'wf-4',
          name: 'web_fetch',
          arguments: { url: 'https://registry.npmjs.org/zod' },
        },
        {
          workspacePath: dir,
          mode: 'yolo',
          permissionStore: store,
          isSandboxNetworkEgressEnabled: () => true,
        }
      )
      expect(egressAllowed.kind).toBe('allow')

      // 4. web_search: Strict prompts with NO rememberOptions; Scoped auto-allows even with egress on
      const strictSearch = await planUnifiedPolicy(
        { type: 'toolCall', id: 'ws-1', name: 'web_search', arguments: { query: 'pi durable' } },
        {
          workspacePath: dir,
          mode: 'strict',
          permissionStore: store,
          getWebSearchHost: () => 'api.search.brave.com',
          isSandboxNetworkEgressEnabled: () => true,
        }
      )
      expect(strictSearch.kind).toBe('gate')
      if (strictSearch.kind === 'gate' && strictSearch.request.method === 'confirm') {
        expect(strictSearch.request.rememberOptions).toBeUndefined()
        expect(strictSearch.request.message).toContain('pi durable')
      } else {
        throw new Error('Expected confirm gate for strict web_search')
      }

      const scopedSearch = await planUnifiedPolicy(
        { type: 'toolCall', id: 'ws-2', name: 'web_search', arguments: { query: 'pi durable' } },
        {
          workspacePath: dir,
          mode: 'scoped',
          permissionStore: store,
          getWebSearchHost: () => 'api.search.brave.com',
          isSandboxNetworkEgressEnabled: () => true,
        }
      )
      expect(scopedSearch.kind).toBe('allow')

      // 5. Explicit deny rule on search host blocks web_search unconditionally
      await store.addRule({
        scope: 'local',
        category: 'network_host',
        action: 'deny',
        pattern: 'api.search.brave.com',
      })
      const deniedSearch = await planUnifiedPolicy(
        { type: 'toolCall', id: 'ws-3', name: 'web_search', arguments: { query: 'pi' } },
        {
          workspacePath: dir,
          mode: 'yolo',
          permissionStore: store,
          getWebSearchHost: () => 'api.search.brave.com',
        }
      )
      expect(deniedSearch.kind).toBe('block')

      // 6. Readonly subagents remain locked out of web_fetch and web_search
      const roBounds = buildSubagentPolicyBounds({
        name: 'explore',
        description: 'readonly',
        instructions: '',
        scope: 'global',
        readonly: true,
      })
      expect(
        evaluateSubagentBounds(
          { type: 'toolCall', id: 'r1', name: 'web_fetch', arguments: { url: 'https://a.test' } },
          roBounds
        )
      ).toBeTruthy()
      expect(
        evaluateSubagentBounds(
          { type: 'toolCall', id: 'r2', name: 'web_search', arguments: { query: 'a' } },
          roBounds
        )
      ).toBeTruthy()

      // 7. Orchestrator plan mode allows read-only web_fetch/web_search (still policy-gated)
      const orchPlanFetch = await planUnifiedPolicy(
        {
          type: 'toolCall',
          id: 'o1',
          name: 'web_fetch',
          arguments: { url: 'https://docs.example.com/' },
        },
        {
          workspacePath: dir,
          mode: 'yolo',
          orchestratorPlanMode: true,
          permissionStore: store,
        }
      )
      expect(orchPlanFetch.kind).toBe('allow')

      // 8. Single-label hosts omit 'always' remember option so persistence cannot throw
      const intranetScoped = await planUnifiedPolicy(
        {
          type: 'toolCall',
          id: 'wf-intranet',
          name: 'web_fetch',
          arguments: { url: 'http://intranet/docs' },
        },
        { workspacePath: dir, mode: 'scoped', permissionStore: store }
      )
      expect(intranetScoped.kind).toBe('gate')
      if (intranetScoped.kind === 'gate' && intranetScoped.request.method === 'confirm') {
        expect(intranetScoped.request.rememberOptions).toEqual([
          { scope: 'conversation', label: 'Allow for conversation' },
        ])
      } else {
        throw new Error('Expected confirm gate for single-label host')
      }
    } finally {
      await unified.close()
    }
  })

  it('registers web_fetch always, toggles web_search live via reloadWebTools, and persists Always allow host under local scope', async () => {
    const dir = makeTempDir('openpi-web-harness-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    let searchConfigured = false
    const faux = fauxProvider()
    const offeredToolsPerTurn: string[][] = []
    const toolResultTexts: string[] = []
    const collectToolResults = (
      messages: readonly {
        role: string
        content?: string | readonly { type: string; text?: string }[]
      }[]
    ): void => {
      for (const msg of messages) {
        if (msg.role !== 'toolResult' || !Array.isArray(msg.content)) continue
        for (const block of msg.content) {
          if (block.type === 'text' && block.text) toolResultTexts.push(block.text)
        }
      }
    }
    const activeToolNames = (
      messages: readonly {
        role: string
        toolsAdded?: readonly { name: string }[]
        toolsRemoved?: readonly { name: string }[]
      }[]
    ): string[] => {
      const active = new Set<string>()
      for (const msg of messages) {
        if (msg.role !== 'system') continue
        for (const r of msg.toolsRemoved ?? []) active.delete(r.name)
        for (const a of msg.toolsAdded ?? []) active.add(a.name)
      }
      return [...active]
    }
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
        collectToolResults(ctx.messages)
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
        collectToolResults(ctx.messages)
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
        getSearchHost: () => (searchConfigured ? 'api.search.brave.com' : null),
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
      const conv = await harness.createConversation({
        cwd: dir,
        model: modelRef,
      })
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

  it('drops stale concurrent reloadWebTools results so older true cannot overwrite newer false', async () => {
    const dir = makeTempDir('openpi-web-reload-race-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    let resolveFirst!: (value: boolean) => void
    let resolveSecond!: (value: boolean) => void
    let callIdx = 0
    const faux = fauxProvider()
    const offeredToolsPerTurn: string[][] = []
    faux.setResponses([
      (ctx) => {
        const active = new Set<string>()
        for (const msg of ctx.messages) {
          if (msg.role !== 'system') continue
          for (const r of msg.toolsRemoved ?? []) active.delete(r.name)
          for (const a of msg.toolsAdded ?? []) active.add(a.name)
        }
        offeredToolsPerTurn.push([...active])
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
          if (callIdx === 2) return new Promise<boolean>((resolve) => (resolveFirst = resolve))
          return new Promise<boolean>((resolve) => (resolveSecond = resolve))
        },
        getSearchHost: () => null,
        fetchUrl: async (url) => `fetched:${url}`,
        searchWeb: async (q) => `searched:${q}`,
      },
    })

    try {
      const conv = await harness.createConversation({ cwd: dir, model: modelRef })
      const p1 = harness.reloadWebTools()
      const p2 = harness.reloadWebTools()
      resolveSecond(false)
      await p2
      resolveFirst(true)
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
