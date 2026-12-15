import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  createRegistry,
  defineExtension,
  type Conversation,
  type Extension,
} from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CustomizationDiagnostic } from '../src/lib/ipc'
import { mcpExtensionName } from '../electron/pi/durable/mcpConfig'
import { createWorkspaceMcpController } from '../electron/pi/durable/mcpWiring'
import { createMcpIsolationReconciler } from '../electron/pi/durable/multiHarnessMcp'
import {
  buildChildAgentChange,
  SUBAGENTS_EXTENSION_NAME,
} from '../electron/pi/durable/subagentAgents'
import { isGateTaskStale } from '../electron/pi/durable/uiGate'
import { discoverDurableCustomizationsInventory } from '../electron/services/durableInventory'

const FIXTURE = path.resolve(__dirname, 'fixtures/mcp-stdio-server.js')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Pre-PR P1 hardening regressions', () => {
  it('Finding 1: subagent buildChildAgentChange + reconciler preserve openpi.subagents removal and foreign MCP isolation', async () => {
    const registry = createRegistry()
    const subagentsExt = defineExtension({ name: SUBAGENTS_EXTENSION_NAME })
    const foreignMcpB = defineExtension({ name: 'openpi.mcp.ws_b.secret' })
    registry.install(subagentsExt)
    registry.install(foreignMcpB)

    const change = buildChildAgentChange(
      undefined,
      { extensions: [subagentsExt], tools: [], callable: [] },
      [foreignMcpB]
    )
    const removedNames =
      change.extensions && 'remove' in change.extensions
        ? (change.extensions.remove ?? []).map((e) => e.name)
        : []
    expect(removedNames).toContain(SUBAGENTS_EXTENSION_NAME)
    expect(removedNames).toContain('openpi.mcp.ws_b.secret')

    // Reconciler must reconcile untracked child conversations AND keep openpi.subagents removed.
    const configured: Array<{ id: number; remove: string[] }> = []
    const makeConv = (id: number, ownerKind: 'ownerless' | 'task'): Conversation =>
      ({
        id: id as never,
        owner: ownerKind === 'task' ? { kind: 'task', taskId: 99 } : undefined,
        configure: vi.fn(async (c: { extensions?: { remove?: Extension[] } | null }) => {
          configured.push({
            id,
            remove:
              (c.extensions && 'remove' in c.extensions ? c.extensions.remove : [])?.map(
                (e) => e.name
              ) ?? [],
          })
        }),
      }) as unknown as Conversation

    const childConv = makeConv(42, 'task')
    const childWorkspaces = new Map<number, string>([[42, '/ws-a']])
    const reconciler = createMcpIsolationReconciler({
      registry,
      foreignMcpExtensionsFor: (cwd) => (cwd === '/ws-a' ? ['openpi.mcp.ws_b.secret'] : []),
      childWorkspaces,
      getConversation: async (id) => (id === 42 ? childConv : undefined),
      ctx: BACKGROUND_CONTEXT,
    })

    await reconciler.reconcile([])
    expect(configured).toHaveLength(1)
    expect(configured[0]?.id).toBe(42)
    expect(configured[0]?.remove).toEqual(
      expect.arrayContaining([SUBAGENTS_EXTENSION_NAME, 'openpi.mcp.ws_b.secret'])
    )
  })

  it('Finding 2: isGateTaskStale preserves running/call tasks during park()/#wakeGate and prunes terminal/aborted tasks', () => {
    expect(isGateTaskStale(undefined)).toBe(true)
    expect(isGateTaskStale({ state: { status: 'sleeping' } })).toBe(false)
    // Between park() commit and parkAtGate() commit, or during #wakeGate re-evaluation:
    expect(isGateTaskStale({ state: { status: 'running', checkpoint: { phase: 'call' } } })).toBe(
      false
    )
    // Abort requested or moved past call phase or terminal:
    expect(
      isGateTaskStale({
        state: { status: 'running', checkpoint: { phase: 'call' } },
        abortRequested: true,
      })
    ).toBe(true)
    expect(
      isGateTaskStale({ state: { status: 'running', checkpoint: { phase: 'execute' } } })
    ).toBe(true)
    expect(isGateTaskStale({ state: { status: 'terminal' } })).toBe(true)
  })

  it('Finding 3: project .pi/mcp.json global overrides validate cleanly and shadow global extension only in that workspace', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mcp-override-')))
    dirs.push(root)
    const agentDir = path.join(root, 'agent')
    const wsDisable = path.join(root, 'ws-disable')
    const wsOverride = path.join(root, 'ws-override')
    const wsDefault = path.join(root, 'ws-default')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.mkdirSync(path.join(wsDisable, '.pi'), { recursive: true })
    fs.mkdirSync(path.join(wsOverride, '.pi'), { recursive: true })
    fs.mkdirSync(wsDefault, { recursive: true })

    // Global server `shared`
    fs.writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: { shared: { command: process.execPath, args: [FIXTURE] } },
      })
    )
    // Workspace A disables global `shared`
    fs.writeFileSync(
      path.join(wsDisable, '.pi', 'mcp.json'),
      JSON.stringify({ mcpServers: { shared: { enabled: false } } })
    )
    // Workspace B overrides global `shared` exposure
    fs.writeFileSync(
      path.join(wsOverride, '.pi', 'mcp.json'),
      JSON.stringify({ mcpServers: { shared: { exposure: 'direct' } } })
    )

    const diagnostics: CustomizationDiagnostic[] = []
    const registry = createRegistry()
    const ctrl = createWorkspaceMcpController({
      registry,
      userAgentDir: agentDir,
      toolsEnabled: true,
      isTrusted: () => true,
      localWorkspaceOf: (cwd) => cwd ?? '',
      warnedUntrusted: new Set(),
      diagnostics,
    })
    try {
      await ctrl.sync(wsDisable)
      await ctrl.sync(wsOverride)
      await ctrl.sync(wsDefault)

      expect(diagnostics.some((d) => d.message.includes('does not exist'))).toBe(false)
      const globalExtName = mcpExtensionName('shared')
      // Disabled & overridden workspaces exclude global `openpi.mcp.shared` so it cannot shadow.
      expect(ctrl.foreignExtensionsFor(wsDisable)).toContain(globalExtName)
      expect(ctrl.foreignExtensionsFor(wsOverride)).toContain(globalExtName)
      // Unrelated workspace keeps global `openpi.mcp.shared` active (not in foreign list).
      expect(ctrl.foreignExtensionsFor(wsDefault)).not.toContain(globalExtName)
    } finally {
      await ctrl.close()
    }
  })

  it('Greptile P2: discoverDurableCustomizationsInventory honors workspaceTrusted for project skills', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-inv-trust-')))
    dirs.push(root)
    const agentDir = path.join(root, 'agent')
    const ws = path.join(root, 'ws')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.mkdirSync(path.join(ws, '.pi', 'skills', 'untrusted-proj'), { recursive: true })
    fs.writeFileSync(
      path.join(ws, '.pi', 'skills', 'untrusted-proj', 'SKILL.md'),
      '---\nname: untrusted-proj\ndescription: Untrusted\n---\nbody\n'
    )

    const untrusted = discoverDurableCustomizationsInventory({
      cwd: ws,
      agentDir,
      workspaceTrusted: false,
      applyPreference: (item) => item,
    })
    expect(untrusted.items.some((i) => i.name === 'untrusted-proj')).toBe(false)

    const trusted = discoverDurableCustomizationsInventory({
      cwd: ws,
      agentDir,
      workspaceTrusted: true,
      applyPreference: (item) => item,
    })
    expect(trusted.items.some((i) => i.name === 'untrusted-proj')).toBe(true)
  })
})
