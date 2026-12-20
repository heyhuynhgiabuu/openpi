import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { planUnifiedPolicy } from '../electron/pi/durable/policyEvaluation'
import { assertWebSearchConfigAllowed } from '../electron/pi/durable/policyWebEval'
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

describe('openpi.web policy, egress, signalKey & subagent bounds', () => {
  it('enforces local network_host rules, sandbox_network_egress on both web tools, and Scoped/Strict rules', async () => {
    const dir = makeTempDir('openpi-web-policy-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)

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

      // sandbox_network_egress blocks un-allowlisted web_search across Scoped & YOLO
      const braveTarget = {
        provider: 'brave' as const,
        host: 'api.search.brave.com',
        port: 443,
      }
      const searchEgressBlocked = await planUnifiedPolicy(
        { type: 'toolCall', id: 'ws-egress-1', name: 'web_search', arguments: { query: 'secret' } },
        {
          workspacePath: dir,
          mode: 'yolo',
          permissionStore: store,
          getWebSearchTarget: () => braveTarget,
          isSandboxNetworkEgressEnabled: () => true,
        }
      )
      expect(searchEgressBlocked.kind).toBe('block')
      expect(searchEgressBlocked.kind === 'block' ? searchEgressBlocked.reason : '').toContain(
        'Network Egress'
      )

      const searxEgressBlocked = await planUnifiedPolicy(
        { type: 'toolCall', id: 'ws-egress-2', name: 'web_search', arguments: { query: 'secret' } },
        {
          workspacePath: dir,
          mode: 'scoped',
          permissionStore: store,
          getWebSearchTarget: () => ({ provider: 'searxng', host: '127.0.0.1', port: 8080 }),
          isSandboxNetworkEgressEnabled: () => true,
        }
      )
      expect(searxEgressBlocked.kind).toBe('block')

      await store.addRule({
        scope: 'local',
        category: 'network_host',
        action: 'allow',
        pattern: 'api.search.brave.com',
      })
      const strictSearch = await planUnifiedPolicy(
        { type: 'toolCall', id: 'ws-1', name: 'web_search', arguments: { query: 'pi durable' } },
        {
          workspacePath: dir,
          mode: 'strict',
          permissionStore: store,
          getWebSearchTarget: () => braveTarget,
          isSandboxNetworkEgressEnabled: () => true,
        }
      )
      expect(strictSearch.kind).toBe('gate')
      if (strictSearch.kind === 'gate' && strictSearch.request.method === 'confirm') {
        expect(strictSearch.signalKey).toBe('policy:ws-1:web_search:brave:api.search.brave.com:443')
        expect(strictSearch.request.rememberOptions).toBeUndefined()
        expect(strictSearch.request.message).toContain('pi durable')
        expect(strictSearch.request.message).toContain('Provider host: api.search.brave.com')
      } else {
        throw new Error('Expected confirm gate for strict web_search')
      }

      const tavilyStrict = await planUnifiedPolicy(
        { type: 'toolCall', id: 'ws-1', name: 'web_search', arguments: { query: 'pi durable' } },
        {
          workspacePath: dir,
          mode: 'strict',
          permissionStore: store,
          getWebSearchTarget: () => ({ provider: 'tavily', host: 'api.tavily.com', port: 443 }),
        }
      )
      expect(tavilyStrict.kind).toBe('gate')
      if (tavilyStrict.kind === 'gate') {
        expect(tavilyStrict.signalKey).toBe('policy:ws-1:web_search:tavily:api.tavily.com:443')
        expect(tavilyStrict.signalKey).not.toBe(strictSearch.signalKey)
      }

      const searxPortGate = await planUnifiedPolicy(
        { type: 'toolCall', id: 'ws-sx', name: 'web_search', arguments: { query: 'docs' } },
        {
          workspacePath: dir,
          mode: 'strict',
          permissionStore: store,
          getWebSearchTarget: () => ({ provider: 'searxng', host: 'searx.local', port: 8080 }),
        }
      )
      expect(searxPortGate.kind).toBe('gate')
      if (searxPortGate.kind === 'gate' && searxPortGate.request.method === 'confirm') {
        expect(searxPortGate.signalKey).toBe('policy:ws-sx:web_search:searxng:searx.local:8080')
        expect(searxPortGate.request.message).toContain('Provider host: searx.local:8080')
      }

      const scopedSearch = await planUnifiedPolicy(
        { type: 'toolCall', id: 'ws-2', name: 'web_search', arguments: { query: 'pi durable' } },
        {
          workspacePath: dir,
          mode: 'scoped',
          permissionStore: store,
          getWebSearchTarget: () => braveTarget,
          isSandboxNetworkEgressEnabled: () => true,
        }
      )
      expect(scopedSearch.kind).toBe('allow')

      const missingTarget = await planUnifiedPolicy(
        { type: 'toolCall', id: 'ws-null', name: 'web_search', arguments: { query: 'pi' } },
        { workspacePath: dir, mode: 'strict', permissionStore: store }
      )
      expect(missingTarget.kind).toBe('block')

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
          getWebSearchTarget: () => braveTarget,
        }
      )
      expect(deniedSearch.kind).toBe('block')

      expect(() =>
        assertWebSearchConfigAllowed(
          { provider: 'tavily', host: 'api.tavily.com', port: 443 },
          { permissionStore: store, approvedTarget: braveTarget }
        )
      ).toThrow(/changed after approval/i)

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
})
