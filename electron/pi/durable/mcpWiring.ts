import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Registry } from '@earendil-works/pi-durable'
import { ensureToolSearchInstalled, hasDeferredTools } from './toolSearch'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { loadDurableMcpConfig, mcpExtensionName, type DurableMcpServer } from './mcpConfig'
import { startMcpServers, type DurableMcpOAuthHooks, type McpServerBridgeHandle } from './mcp'

/** Emit one diagnostic warning when an untrusted local workspace contains `.pi/mcp.json` or `.pi/agents`. */
export function warnUntrustedProjectConfig(
  ws: string,
  trusted: boolean,
  warned: Set<string>,
  diagnostics: CustomizationDiagnostic[]
): void {
  if (!ws || trusted || warned.has(ws)) return
  if (existsSync(path.join(ws, '.pi', 'mcp.json')) || existsSync(path.join(ws, '.pi', 'agents'))) {
    warned.add(ws)
    diagnostics.push({
      type: 'warning',
      message: `Workspace "${ws}" is untrusted; project .pi/mcp.json and .pi/agents/*.md are disabled until trusted.`,
    })
  }
}

export interface InstalledDurableMcp {
  ready: Promise<void>
  close: () => Promise<void>
}

export function installDurableMcp(
  registry: Registry,
  options: {
    agentDir: string
    workspacePath: string
    projectTrusted: boolean
  },
  diagnostics: CustomizationDiagnostic[]
): InstalledDurableMcp {
  const config = loadDurableMcpConfig(options)
  diagnostics.push(...config.errors.map((message) => ({ type: 'warning' as const, message })))
  const bridge = startMcpServers(
    registry,
    config.servers,
    options.workspacePath || undefined,
    (message) => diagnostics.push({ type: 'warning', message })
  )
  const hasEnabled = config.servers.some((server) => server.enabled && server.exposure !== 'hidden')
  if (hasEnabled) {
    try {
      ensureToolSearchInstalled(registry, {
        userAgentDir: options.agentDir,
        workspacePath: options.workspacePath,
        projectTrusted: options.projectTrusted,
      })
    } catch (error) {
      void bridge.close().catch(() => undefined)
      throw error
    }
  }
  return { ready: bridge.ready, close: bridge.close }
}

interface PoolEntry {
  trusted: boolean
  configSig: string
  handle: McpServerBridgeHandle
  shadowedGlobalExtensions: string[]
}

function serverConfigSignature(server: DurableMcpServer): string {
  return JSON.stringify(server)
}

function workspaceScopeTag(ws: string): string {
  return `ws_${createHash('sha256').update(ws).digest('hex').slice(0, 8)}`
}

/**
 * Serialized, per-workspace MCP pool for `MultiHarnessEnvironment`:
 * - Global MCP servers live in one shared pool entry and are never killed on workspace switches.
 * - Trusted project `.pi/mcp.json` servers live in workspace-scoped extensions so opening Workspace B
 *   never tears down Workspace A's running MCP servers, and `foreignExtensionsFor(ws)` lets
 *   conversations exclude other workspaces' project MCP extensions.
 */
export function createWorkspaceMcpController(deps: {
  registry: Registry
  userAgentDir?: string
  toolsEnabled: boolean
  isTrusted: (cwd?: string) => boolean
  localWorkspaceOf: (cwd?: string | null) => string
  warnedUntrusted: Set<string>
  diagnostics: CustomizationDiagnostic[]
  mcpOAuth?: DurableMcpOAuthHooks
}): {
  sync(workspacePath: string): Promise<void>
  reloadGlobal(options?: { forceWorkspaces?: boolean }): Promise<void>
  foreignExtensionsFor(workspacePath: string): string[]
  close(): Promise<void>
} {
  let closed = false
  let globalHandle: McpServerBridgeHandle | null = null
  const globalByName = new Map<string, DurableMcpServer>()
  const workspacePools = new Map<string, PoolEntry>()
  let chain: Promise<void> = Promise.resolve()

  const ensureToolSearch = (): void => {
    if (closed) return
    ensureToolSearchInstalled(deps.registry, {
      userAgentDir: deps.userAgentDir,
      workspacePath: null,
      projectTrusted: false,
    })
  }

  const enqueue = (fn: () => Promise<void>): Promise<void> => {
    const next = chain.then(fn)
    chain = next.catch(() => undefined)
    return next
  }

  const ensureGlobalLoaded = (): void => {
    if (closed || globalHandle || !deps.userAgentDir || !deps.toolsEnabled) return
    const cfg = loadDurableMcpConfig({
      agentDir: deps.userAgentDir,
      workspacePath: '',
      projectTrusted: false,
    })
    deps.diagnostics.push(...cfg.errors.map((message) => ({ type: 'warning' as const, message })))
    globalByName.clear()
    for (const server of cfg.servers) globalByName.set(server.name, server)
    if (
      cfg.servers.some((s) => s.enabled && s.exposure !== 'hidden') ||
      hasDeferredTools(deps.registry)
    ) {
      ensureToolSearch()
    }
    globalHandle = startMcpServers(
      deps.registry,
      cfg.servers,
      undefined,
      (message) => deps.diagnostics.push({ type: 'warning', message }),
      undefined,
      undefined,
      deps.mcpOAuth
    )
  }

  const syncWorkspaceLocked = async (ws: string, forceReload = false): Promise<void> => {
    const trusted = deps.isTrusted(ws)
    warnUntrustedProjectConfig(ws, trusted, deps.warnedUntrusted, deps.diagnostics)
    const existing = workspacePools.get(ws)
    if (!trusted) {
      if (existing) {
        workspacePools.delete(ws)
        await existing.handle.close().catch(() => undefined)
      }
      return
    }
    // Load with real `agentDir` so project `.pi/mcp.json` overrides of global servers validate & merge.
    const mergedCfg = loadDurableMcpConfig({
      agentDir: deps.userAgentDir ?? '',
      workspacePath: ws,
      projectTrusted: true,
    })
    const shadowedGlobalExtensions: string[] = []
    const workspaceServers: DurableMcpServer[] = []
    for (const server of mergedCfg.servers) {
      const base = globalByName.get(server.name)
      if (!base) {
        workspaceServers.push(server)
      } else if (serverConfigSignature(server) !== serverConfigSignature(base)) {
        shadowedGlobalExtensions.push(mcpExtensionName(server.name))
        workspaceServers.push(server)
      }
    }
    const configSig = JSON.stringify({ workspaceServers, shadowedGlobalExtensions })
    if (!forceReload && existing && existing.trusted && existing.configSig === configSig) return
    if (existing) {
      workspacePools.delete(ws)
      await existing.handle.close().catch(() => undefined)
    }
    if (closed) return
    deps.diagnostics.push(
      ...mergedCfg.errors.map((message) => ({ type: 'warning' as const, message }))
    )
    const activeWorkspaceServers = workspaceServers.filter(
      (s) => s.enabled && s.exposure !== 'hidden'
    )
    if (activeWorkspaceServers.some((s) => s.enabled && s.exposure !== 'hidden')) {
      ensureToolSearch()
    }
    let poolHandle: McpServerBridgeHandle | null = null
    const guardExecution = (): string | null => {
      if (deps.isTrusted(ws)) return null
      const stale = poolHandle
      void enqueue(async () => {
        const current = workspacePools.get(ws)
        if (stale && current?.handle === stale) {
          workspacePools.delete(ws)
          await stale.close().catch(() => undefined)
        }
      })
      return `Blocked: workspace "${ws}" trust was revoked after project configuration changed. Re-trust the workspace in Customizations to use project MCP servers.`
    }
    const handle = startMcpServers(
      deps.registry,
      activeWorkspaceServers,
      ws,
      (message) => deps.diagnostics.push({ type: 'warning', message }),
      workspaceScopeTag(ws),
      guardExecution,
      deps.mcpOAuth
    )
    poolHandle = handle
    workspacePools.set(ws, { trusted: true, configSig, handle, shadowedGlobalExtensions })
  }

  return {
    sync(workspacePath: string): Promise<void> {
      return enqueue(async () => {
        if (closed || !deps.userAgentDir || !deps.toolsEnabled) return
        ensureGlobalLoaded()
        const ws = deps.localWorkspaceOf(workspacePath)
        if (!ws) return
        await syncWorkspaceLocked(ws)
      })
    },

    reloadGlobal(options?: { forceWorkspaces?: boolean }): Promise<void> {
      return enqueue(async () => {
        if (closed || !deps.userAgentDir || !deps.toolsEnabled) return
        if (globalHandle) {
          const prev = globalHandle
          globalHandle = null
          await prev.close().catch(() => undefined)
        }
        if (closed) return
        ensureGlobalLoaded()
        const force = options?.forceWorkspaces === true
        for (const ws of [...workspacePools.keys()]) {
          await syncWorkspaceLocked(ws, force)
        }
      })
    },

    foreignExtensionsFor(workspacePath: string): string[] {
      const ws = deps.localWorkspaceOf(workspacePath)
      const foreign: string[] = []
      for (const [poolWs, entry] of workspacePools) {
        if (poolWs !== ws) foreign.push(...entry.handle.extensionNames)
        else foreign.push(...entry.shadowedGlobalExtensions)
      }
      return foreign
    },

    close(): Promise<void> {
      closed = true
      return enqueue(async () => {
        const closes: Promise<void>[] = []
        if (globalHandle) {
          closes.push(globalHandle.close())
          globalHandle = null
        }
        for (const entry of workspacePools.values()) closes.push(entry.handle.close())
        workspacePools.clear()
        await Promise.allSettled(closes)
      })
    },
  }
}
