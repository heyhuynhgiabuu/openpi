import type { Context } from '@earendil-works/chord/context'
import type * as pi from '@earendil-works/pi-durable'
import { AgentDoc, createRegistry } from '@earendil-works/pi-durable'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../../src/lib/workspaceLocation'
import type { ImageProcessor } from '@earendil-works/pi-durable/tools'
import type { BashRunner } from './bash'
import {
  cancelAllBashRunners,
  evictRemoteBashRunners,
  getOrCreateBashRunner,
} from './bashRunnerFactory'
import { installDurableCodemode } from './codemodeWiring'
import { disabledBuiltinExtensionsFor } from './toolSearch'
import {
  createMultiHarnessToolInstallers,
  installPolicyAndReviewExtensions,
  installSubagentsExtensionIfEnabled,
} from './multiHarnessTools'
import { discoverCustomizations, type DurableCustomizations } from './customizations'
import type { PiEnvFileResult } from './fileSearch'
import { createWorkspaceFileSearchPool } from './fileSearchPool'
import { conversationIdOf } from './ids'
import { createMemoizedPiImages } from './inputImages'
import { createWorkspaceMcpController, warnUntrustedProjectConfig } from './mcpWiring'
import {
  createMultiHarnessEnvController,
  effectiveAgentCwd,
  type MultiHarnessEnvController,
} from './multiHarnessEnv'
import type { MultiDurableHarnessOptions } from './multiHarnessTypes'
import {
  createHarnessPermissionController,
  type HarnessPermissionController,
} from './multiHarnessPermissions'
import { dynamicCustomizationsExtension } from './sections'
import {
  discoverSubagentPresets,
  findSubagentPreset,
  type SubagentResolveContext,
} from './subagentAgents'
import { createOwnerRootResolver } from './subagentOwnership'
import { createDurableUiGateController, type DurableUiGateController } from './uiGate'

export interface MultiHarnessEnvironment {
  readonly registry: pi.Registry
  readonly envController: MultiHarnessEnvController
  readonly uiGate: DurableUiGateController
  readonly permissions: HarnessPermissionController
  readonly diagnostics: CustomizationDiagnostic[]
  bindHarness(harness: pi.Harness): void
  resolveCustomizations(cwd?: string): Promise<DurableCustomizations>
  bashRunnerFor(conversationId: number, cwd: string): Promise<BashRunner>
  evictRemoteTarget(targetId: string): void
  installCodemode(): { close(): Promise<void> }
  installMcp(): Promise<(() => Promise<void>) | undefined>
  closeMcp(): Promise<void>
  reloadMcp(options?: { forceWorkspaces?: boolean }): Promise<void>
  syncWorkspaceTrust(workspacePath: string): Promise<void>
  foreignMcpExtensionsFor(workspacePath: string, isGondolin?: boolean): string[]
  searchWorkspaceFiles(cwd: string, q: string, n?: number): Promise<PiEnvFileResult[] | null>
  closeFileSearches(): Promise<void>
  getImageProcessor(): Promise<ImageProcessor | undefined>
  installCodingTools(): Promise<void>
  reloadWebTools(): Promise<void>
  installDesktopTools(): Promise<void>
  cancelAllBash(): void
  clearCaches(): void
}

export function createMultiHarnessEnvironment(
  options: MultiDurableHarnessOptions,
  workspaceOf: (conversationId: number) => string | null,
  ctx: Context
): MultiHarnessEnvironment {
  const diagnostics: CustomizationDiagnostic[] = []
  const customizationsCache = new Map<string, DurableCustomizations>()
  const bashRunners = new Map<string, BashRunner>()
  const warnedUntrustedWorkspaces = new Set<string>()
  let harnessRef: pi.Harness | null = null
  let codemodeExtName: string | undefined

  const localWorkspaceOf = (cwd?: string | null): string =>
    cwd && !isRemoteWorkspaceKey(cwd) ? cwd : ''
  const warnUntrusted = (ws: string, trusted: boolean): void =>
    warnUntrustedProjectConfig(ws, trusted, warnedUntrustedWorkspaces, diagnostics)
  const resolveOwnerRootId = createOwnerRootResolver(options.storage)
  const isTrusted = (cwd?: string): boolean =>
    Boolean(cwd && !isRemoteWorkspaceKey(cwd) && options.isWorkspaceTrusted?.(cwd))
  const pushWarn = (message: string): void => void diagnostics.push({ type: 'warning', message })
  const permissions = createHarnessPermissionController({
    getHarness: () => harnessRef,
    permissionStore: options.permissionStore,
    resolveOwnerRootId,
    ctx,
  })
  const uiGate = createDurableUiGateController({
    getHarness: () => harnessRef,
    isGateConversationAllowed: options.isGateConversationAllowed,
    onGateOpened: options.onUiGateOpened,
    onGateClosed: options.onUiGateClosed,
    onGrantConversation: permissions.onGrantConversation,
    onGrantAlways: permissions.onGrantAlways,
    onSkipPreApplyTurn: permissions.onSkipPreApplyTurn,
  })
  const getImageProcessor = createMemoizedPiImages(pushWarn)
  const envController = createMultiHarnessEnvController({
    defaultCwd: process.cwd(),
    useLocalDaemon: options.useLocalDaemon ?? true,
    getHarness: () => harnessRef,
    sandbox: options.sandbox,
    egressProxy: options.egressProxy,
    gondolinPool: options.gondolinPool,
    isStrictHomeReadsEnabled: options.isStrictHomeReadsEnabled,
    resolveConversationReadOnlyDirs: options.resolveConversationReadOnlyDirs,
    resolveSshTarget: options.resolveSshTarget,
    resolveRemoteBinary: options.resolveRemoteBinary,
    createRemoteEnv: options.createRemoteEnv,
    openRemoteTerminal: options.openRemoteTerminal,
    resolveOwnerRootId,
    onWarning: pushWarn,
  })

  const resolveCustomizations = async (
    cwd?: string,
    meta?: { conversationId: number; read: pi.DocumentReader; context: Context }
  ): Promise<DurableCustomizations> => {
    const isolated =
      Boolean(cwd && isRemoteWorkspaceKey(cwd)) ||
      (meta !== undefined &&
        (await envController.ensureState(meta.conversationId, meta.read, meta.context)).kind !==
          'local')
    const trusted = !isolated && isTrusted(cwd)
    const workspacePath = isolated ? null : (cwd ?? null)
    const key = `${workspacePath ?? ''}\u0000${trusted ? '1' : '0'}\u0000${isolated ? '1' : '0'}`
    const cached = customizationsCache.get(key)
    if (cached) return cached
    const found = await discoverCustomizations({
      userAgentDir: options.userAgentDir ?? '',
      workspacePath,
      projectTrusted: trusted,
    })
    const result = isolated ? { ...found, isRemote: true } : found
    customizationsCache.set(key, result)
    return result
  }

  const resolveToolContext = async (
    conversationId: number,
    read: pi.DocumentReader,
    hookCtx: Context
  ): Promise<{ workspacePath: string | null; isRemote: boolean; isGondolin?: boolean }> => {
    const state = await envController.ensureState(conversationId, read, hookCtx)
    if (state.kind === 'remote') return { workspacePath: state.remoteCwd, isRemote: true }
    const isGondolin = state.kind === 'gondolin'
    const ws = workspaceOf(conversationId)
    if (ws) return { workspacePath: effectiveAgentCwd(ws), isRemote: false, isGondolin }
    const agent = await read.snapshot(AgentDoc, conversationIdOf(conversationId), hookCtx)
    return { workspacePath: agent?.cwd ?? null, isRemote: false, isGondolin }
  }

  const isRemoteSub = async (cwd?: string, sub?: SubagentResolveContext): Promise<boolean> =>
    isRemoteWorkspaceKey(cwd ?? '') ||
    (sub !== undefined &&
      (await envController.ensureState(sub.conversationId, sub.read, sub.context)).kind !== 'local')
  const discoverPresets = async (cwd?: string, sub?: SubagentResolveContext) => {
    const isolated = await isRemoteSub(cwd, sub)
    const ws = isolated ? '' : localWorkspaceOf(cwd)
    const trusted = !isolated && isTrusted(ws)
    if (!isolated) warnUntrusted(ws, trusted)
    return discoverSubagentPresets({
      userAgentDir: options.userAgentDir,
      workspacePath: ws || null,
      projectTrusted: trusted,
    })
  }
  const registry = createRegistry()
  if (options.userAgentDir) registry.install(dynamicCustomizationsExtension(resolveCustomizations))
  installPolicyAndReviewExtensions({
    registry,
    options,
    hookBridge: uiGate.hookBridge,
    resolveToolContext,
    canonicalizeRemotePath: (id, p, hookCtx) =>
      envController.canonicalizeRemotePath(id, p, hookCtx),
    readRemoteFile: (id, filePath, _s, hookCtx) =>
      envController.readRemoteFileForReview(id, filePath, hookCtx ?? ctx),
    resolveOwnerRootId,
    resolveSubagentPresetReadonly: async (id, presetName, read, hookCtx) => {
      const toolCtx = await resolveToolContext(id, read, hookCtx)
      const presets = await discoverPresets(toolCtx.workspacePath ?? undefined, {
        conversationId: id,
        read,
        context: hookCtx,
      })
      return findSubagentPreset(presets, presetName)?.readonly === true
    },
  })
  const fileSearchPool = createWorkspaceFileSearchPool(envController)
  const mcpController = createWorkspaceMcpController({
    registry,
    userAgentDir: options.userAgentDir,
    toolsEnabled: options.tools !== false,
    isTrusted,
    localWorkspaceOf,
    warnedUntrusted: warnedUntrustedWorkspaces,
    diagnostics,
    mcpOAuth: options.mcpOAuth,
  })
  const foreignMcpExtensionsFor = (ws: string, isGondolin = false): string[] => {
    const base = isGondolin
      ? registry
          .snapshot()
          .installed()
          .map((e) => e.name)
          .filter((n) => n.startsWith('coca.mcp'))
      : mcpController.foreignExtensionsFor(ws)
    const localWs = isGondolin ? '' : localWorkspaceOf(ws)
    return [
      ...base,
      ...disabledBuiltinExtensionsFor(registry, codemodeExtName, {
        userAgentDir: options.userAgentDir,
        workspacePath: localWs,
        projectTrusted: !isGondolin && isTrusted(localWs),
      }),
    ]
  }
  installSubagentsExtensionIfEnabled({
    registry,
    options,
    isRemoteSub,
    localWorkspaceOf,
    isTrusted,
    discoverPresets,
    foreignExtensionsFor: foreignMcpExtensionsFor,
  })

  return {
    registry,
    envController,
    uiGate,
    permissions,
    diagnostics,
    bindHarness(harness: pi.Harness): void {
      harnessRef = harness
    },
    getImageProcessor,
    resolveCustomizations,
    bashRunnerFor: (conversationId: number, cwd: string): Promise<BashRunner> =>
      getOrCreateBashRunner({
        conversationId,
        cwd,
        envController,
        bashRunners,
        getHarness: () => harnessRef,
        resolveOwnerRootId,
        ctx,
      }),
    evictRemoteTarget(targetId: string): void {
      evictRemoteBashRunners(bashRunners, targetId)
      envController.evictTarget(targetId)
    },
    installCodemode() {
      const handle = installDurableCodemode(registry, {
        enabled: options.codemode ?? options.tools !== false,
        userAgentDir: options.userAgentDir,
        workspacePath: null,
        projectTrusted: false,
      })
      codemodeExtName = handle.extensionName
      return handle
    },
    async installMcp() {
      await mcpController.sync(options.initialWorkspacePath ?? '')
      return () => mcpController.close()
    },
    closeMcp: () => mcpController.close(),
    async reloadMcp(reloadOptions) {
      customizationsCache.clear()
      await mcpController.reloadGlobal(reloadOptions)
    },
    async syncWorkspaceTrust(ws) {
      customizationsCache.clear()
      await mcpController.sync(ws)
    },
    foreignMcpExtensionsFor,
    searchWorkspaceFiles: (cwd, query, pageSize) => fileSearchPool.search(cwd, query, pageSize),
    closeFileSearches: () => fileSearchPool.closeAll(),
    ...createMultiHarnessToolInstallers({
      registry,
      options,
      hookBridge: uiGate.hookBridge,
      envController,
      getImageProcessor,
    }),
    cancelAllBash: () => cancelAllBashRunners(bashRunners),
    clearCaches: () => customizationsCache.clear(),
  }
}
