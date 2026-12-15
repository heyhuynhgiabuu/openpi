import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createRegistry } from '@earendil-works/pi-durable'
import { describe, expect, it, vi } from 'vitest'
import { createWorkspaceMcpController } from '../electron/pi/durable/mcpWiring'
import { createHarnessPermissionController } from '../electron/pi/durable/multiHarnessPermissions'
import { readConversationPolicy } from '../electron/pi/durable/policyDoc'
import type { BrowserOriginPolicy } from '../electron/services/browser/browserAgentBridge'
import { mcpToolName } from '../electron/services/mcpNaming'
import { matchPermissionRule } from '../electron/services/permissionMatch'
import { verifyWorkspaceTrustManifest } from '../electron/services/workspaceTrustManifest'
import { createMainExtensionUiGate } from '../electron/session/durableMainUiGate'

describe('durableHardeningGates — browser child mode propagation & volatile ask attribution', () => {
  it('updates browserAgentBridge effectiveModeSync for child subagents when parent downgrades (P1-4)', async () => {
    const policies: BrowserOriginPolicy[] = []
    const ctrl = createHarnessPermissionController({
      getHarness: () => null,
      ctx: BACKGROUND_CONTEXT,
    })
    // SAFETY: minimal BrowserAgentBridge stub exercising setOriginPolicy wiring.
    ctrl.attachBrowserBridge({
      setOriginPolicy: (p: BrowserOriginPolicy) => {
        policies.push(p)
      },
    } as never)
    ctrl.syncFromPolicyDoc(42, { rootConversationId: 10, modeOverride: 'yolo' })
    expect(policies[0]?.isAllowed(42, 'https://example.com')).toBe(true)
    await ctrl.setConversationPermissionMode(10, 'strict', false)
    expect(policies[0]?.isAllowed(42, 'https://example.com')).toBe(false)
  })

  it('enriches volatile ask() requests with resolveGateContext attribution (P2-7)', async () => {
    const emitted: Array<{ type: string; request?: { context?: unknown } }> = []
    const gate = createMainExtensionUiGate({
      emitSidecarMessage: (msg) => {
        if (msg.type === 'extension_ui_request') {
          emitted.push({ type: msg.type, request: msg.request })
        }
      },
      log: () => {},
      resolveGateContext: async (id) => ({
        conversationId: id,
        workspaceName: 'openpi',
        sessionTitle: 'Volatile Ask',
      }),
    })
    const promise = gate.ask(
      { id: 'v1', method: 'confirm', title: 'Allow?', message: 'Proceed' },
      undefined,
      7
    )
    await vi.waitFor(() => {
      expect(emitted.length).toBeGreaterThan(0)
    })
    expect(emitted[0]?.request?.context).toEqual({
      conversationId: 7,
      workspaceName: 'openpi',
      sessionTitle: 'Volatile Ask',
    })
    gate.resolve({ id: 'v1', confirmed: true })
    await expect(promise).resolves.toEqual({ id: 'v1', confirmed: true })
  })

  it('matches exact & wildcard MCP rules for server names with __ or trailing _ (Greptile + Reviewer P1)', () => {
    const exposed = mcpToolName('team__prod-api', 'delete-item')
    const rule = {
      id: 'r1',
      scope: 'local' as const,
      category: 'mcp_tool' as const,
      action: 'deny' as const,
      pattern: 'mcp__team__prod-api__delete-item',
      createdAt: '2026-01-01T00:00:00.000Z',
    }
    expect(matchPermissionRule([rule], 'local', 'mcp_tool', exposed)).toBe('deny')
    expect(
      matchPermissionRule([rule], 'local', 'mcp_tool', mcpToolName('team', 'prod-api__delete-item'))
    ).toBe('deny')
    expect(
      matchPermissionRule([rule], 'local', 'mcp_tool', mcpToolName('other', 'delete-item'))
    ).toBeNull()

    // Overlapping `___` boundary (trailing `_` on raw server name `team-prod_`).
    const trailingRule = { ...rule, id: 'r2', pattern: 'mcp__team-prod___delete-item' }
    expect(
      matchPermissionRule(
        [trailingRule],
        'local',
        'mcp_tool',
        mcpToolName('team-prod_', 'delete-item')
      )
    ).toBe('deny')

    // Wildcard rule for raw server containing `__`.
    const wildcardRule = { ...rule, id: 'r3', pattern: 'mcp__team__prod-api__*' }
    expect(matchPermissionRule([wildcardRule], 'local', 'mcp_tool', exposed)).toBe('deny')

    // Permissive `allow` rule with ambiguous multi-`__` raw pattern must NOT reach another server.
    const ambiguousAllow = { ...rule, id: 'r4', action: 'allow' as const }
    expect(matchPermissionRule([ambiguousAllow], 'local', 'mcp_tool', exposed)).toBeNull()
    expect(
      matchPermissionRule(
        [ambiguousAllow],
        'local',
        'mcp_tool',
        mcpToolName('team', 'prod-api__delete-item')
      )
    ).toBeNull()

    // Canonical exposed tool name `allow` rule matches ONLY that exact server/tool.
    const canonicalAllow = { ...ambiguousAllow, id: 'r5', pattern: exposed }
    expect(matchPermissionRule([canonicalAllow], 'local', 'mcp_tool', exposed)).toBe('allow')
    expect(
      matchPermissionRule(
        [canonicalAllow],
        'local',
        'mcp_tool',
        mcpToolName('team', 'prod-api__delete-item')
      )
    ).toBeNull()
  })

  it('backfills rootConversationId for legacy subagents without stored link (Greptile P1)', async () => {
    const snapshots = new Map<number, { modeOverride?: 'strict' | 'scoped' | 'yolo' }>([
      [1, { modeOverride: 'strict' }],
      [9, { modeOverride: 'yolo' }],
    ])
    const reader = {
      snapshot: vi.fn(async (token: { definition?: { kind?: string } }, id: number) =>
        token.definition?.kind === 'openpi.policy.conversation'
          ? snapshots.get(Number(id))
          : undefined
      ),
    }
    // SAFETY: minimal DocumentReader stub exercising legacy subagent root lookup.
    const policy = await readConversationPolicy(
      reader as never,
      9,
      BACKGROUND_CONTEXT,
      async (id) => (id === 9 ? 1 : undefined)
    )
    expect(policy.rootConversationId).toBe(1)
    expect(policy.modeOverride).toBe('strict')
  })

  it('rejects unversioned/malformed stored trust manifest JSON via Zod (Greptile P2)', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-zod-manifest-')))
    try {
      fs.mkdirSync(path.join(dir, '.pi'), { recursive: true })
      fs.writeFileSync(path.join(dir, '.pi', 'mcp.json'), '{}')
      // Missing version: 1 or wrong version must fail Zod parse and force re-trust.
      expect(
        verifyWorkspaceTrustManifest(JSON.stringify({ hashes: { mcp: 'abc' } }), dir).valid
      ).toBe(false)
      expect(
        verifyWorkspaceTrustManifest(JSON.stringify({ version: 2, hashes: { mcp: 'abc' } }), dir)
          .valid
      ).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('blocks already-registered project MCP tools & tears down pool when trust is revoked (Greptile P1)', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mcp-revoke-')))
    const agentDir = path.join(dir, 'agent')
    const ws = path.join(dir, 'ws')
    const fixture = path.resolve(__dirname, 'fixtures/mcp-stdio-server.js')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.mkdirSync(path.join(ws, '.pi'), { recursive: true })
    fs.writeFileSync(
      path.join(ws, '.pi', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          'proj-srv': { command: process.execPath, args: [fixture] },
        },
      })
    )
    let trusted = true
    const registry = createRegistry()
    const ctrl = createWorkspaceMcpController({
      registry,
      userAgentDir: agentDir,
      toolsEnabled: true,
      isTrusted: () => trusted,
      localWorkspaceOf: (c) => c ?? '',
      warnedUntrusted: new Set(),
      diagnostics: [],
    })
    try {
      await ctrl.sync(ws)
      await vi.waitFor(() => {
        const ext = registry
          .snapshot()
          .installed()
          .find((e) => e.name.includes('proj'))
        expect(ext?.tools?.length ?? 0).toBeGreaterThan(0)
      })
      const ext = registry
        .snapshot()
        .installed()
        .find((e) => e.name.includes('proj'))
      const tool = ext?.tools?.[0]
      expect(tool).toBeDefined()
      trusted = false
      // SAFETY: minimal ToolApi stub exercising createWorkspaceMcpController's guardExecution.
      const res = await tool?.execute({ text: 'hi' }, {} as never, BACKGROUND_CONTEXT)
      expect(res).toMatchObject({ isError: true })
      await vi.waitFor(() => {
        expect(
          registry
            .snapshot()
            .installed()
            .some((e) => e.name.includes('proj'))
        ).toBe(false)
      })
    } finally {
      await ctrl.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
