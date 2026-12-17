import type { Context } from '@earendil-works/chord/context'
import type * as pi from '@earendil-works/pi-durable'
import { AgentDoc, createRegistry } from '@earendil-works/pi-durable'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../../src/lib/workspaceLocation'
import { createFitImagesExtension } from '@earendil-works/pi-durable/images/fit'
import type { ImageProcessor } from '@earendil-works/pi-durable/tools'
import { createBashRunner, type BashRunner } from './bash'
import { createBrowserToolsExtension } from './browserTools'
import { createOpenPiCodingTools } from './codingTools'
import { disabledCodemodeExtensionFor, installDurableCodemode } from './codemodeWiring'
import { discoverCustomizations, type DurableCustomizations } from './customizations'
import type { PiEnvFileResult } from './fileSearch'
import { createWorkspaceFileSearchPool } from './fileSearchPool'
import { conversationIdOf } from './ids'
import { createMemoizedPiImages } from './inputImages'
import { createWorkspaceMcpController, warnUntrustedProjectConfig } from './mcpWiring'
import { resolveRegistryExtensions } from './multiHarnessMcp'
import {
  createMultiHarnessEnvController,
  effectiveAgentCwd,
  workspaceEnvStateFromKey,
  type MultiHarnessEnvController,
} from './multiHarnessEnv'
import type { MultiDurableHarnessOptions } from './multiHarnessTypes'
import {
  createHarnessPermissionController,
  installPolicyAndReviewExtensions,
  type HarnessPermissionController,
} from './multiHarnessPermissions'
import { dynamicCustomizationsExtension } from './sections'
import { discoverSubagentPresets, type SubagentResolveContext } from './subagentAgents'
import { createOwnerRootResolver } from './subagentOwnership'
import { createSubagentsExtension } from './subagents'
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
  syncWorkspaceTrust(workspacePath: string): Promise<void>
  foreignMcpExtensionsFor(workspacePath: string): string[]
  searchWorkspaceFiles(
    cwd: string,
    query: string,
    pageSize?: number
  ): Promise<PiEnvFileResult[] | null>
  closeFileSearches(): Promise<void>
  getImageProcessor(): Promise<ImageProcessor | undefined>
  installCodingTools(): void
  installBrowserTools(): Promise<void>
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
    cwd && !isRemoteWorkspaceKey(cwd) ? (options.isWorkspaceTrusted?.(cwd) ?? false) : false
  const pushWarn = (message: string): void => {
    diagnostics.push({ type: 'warning', message })
  }
  const permissions = createHarnessPermissionController({
    getHarness: () => harnessRef,
    permissionStore: options.permissionStore,
    getBrowserBridge: options.browserAgent?.getBridge,
    resolveOwnerRootId,
    ctx,
  })
  const uiGate = createDurableUiGateController({
    getHarness: () => harnessRef,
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
    sandbox: options.sandbox,
    resolveSshTarget: options.resolveSshTarget,
    resolveRemoteBinary: options.resolveRemoteBinary,
    createRemoteEnv: options.createRemoteEnv,
    openRemoteTerminal: options.openRemoteTerminal,
    onWarning: pushWarn,
  })

  async function resolveCustomizations(
    cwd?: string,
    meta?: { conversationId: number; read: pi.DocumentReader; context: Context }
  ): Promise<DurableCustomizations> {
    let remote = Boolean(cwd && isRemoteWorkspaceKey(cwd))
    if (!remote && meta) {
      const state = await envController.ensureState(meta.conversationId, meta.read, meta.context)
      remote = state.kind === 'remote'
    }
    const trusted = remote ? false : isTrusted(cwd)
    const effectiveWorkspace = remote ? null : (cwd ?? null)
    const key = `${effectiveWorkspace ?? ''}\u0000${trusted ? '1' : '0'}\u0000${remote ? '1' : '0'}`
    const cached = customizationsCache.get(key)
    if (cached) return cached
    const found = await discoverCustomizations({
      userAgentDir: options.userAgentDir ?? '',
      workspacePath: effectiveWorkspace,
      projectTrusted: trusted,
    })
    const result = remote ? { ...found, isRemote: true } : found
    customizationsCache.set(key, result)
    return result
  }

  const resolveToolContext = async (
    conversationId: number,
    read: pi.DocumentReader,
    hookCtx: Context
  ): Promise<{ workspacePath: string | null; isRemote: boolean }> => {
    const state = await envController.ensureState(conversationId, read, hookCtx)
    if (state.kind === 'remote') return { workspacePath: state.remoteCwd, isRemote: true }
    const ws = workspaceOf(conversationId)
    if (ws) return { workspacePath: effectiveAgentCwd(ws), isRemote: false }
    // Fallback to persisted AgentDoc.cwd so restarted unopened conversations/subagents
    // can never bypass workspace scope checks with workspacePath: null.
    const agent = await read.snapshot(AgentDoc, conversationIdOf(conversationId), hookCtx)
    return { workspacePath: agent?.cwd ?? null, isRemote: false }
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
    onPolicyDocRead: (id, doc) => permissions.syncFromPolicyDoc(id, doc),
    resolveOwnerRootId,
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
  })
  if (options.tools !== false && options.subagents !== false) {
    const isRemoteSub = async (cwd?: string, sub?: SubagentResolveContext): Promise<boolean> =>
      isRemoteWorkspaceKey(cwd ?? '') ||
      Boolean(
        sub &&
        (await envController.ensureState(sub.conversationId, sub.read, sub.context)).kind ===
          'remote'
      )
    registry.install(
      createSubagentsExtension(
        async (cwd, sub) => {
          const remote = await isRemoteSub(cwd, sub)
          const ws = remote ? '' : localWorkspaceOf(cwd)
          const trusted = !remote && isTrusted(ws)
          if (!remote) warnUntrusted(ws, trusted)
          return discoverSubagentPresets({
            userAgentDir: options.userAgentDir,
            workspacePath: ws || null,
            projectTrusted: trusted,
          })
        },
        async (cwd, sub) =>
          resolveRegistryExtensions(
            registry,
            mcpController.foreignExtensionsFor((await isRemoteSub(cwd, sub)) ? '' : (cwd ?? ''))
          )
      )
    )
  }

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
    async bashRunnerFor(conversationId: number, cwd: string): Promise<BashRunner> {
      const state = envController.stateOf(conversationId) ?? workspaceEnvStateFromKey(cwd)
      const runnerKey =
        state.kind === 'remote' ? `${state.targetId}\u0000${state.remoteCwd}` : `local\u0000${cwd}`
      let runner = bashRunners.get(runnerKey)
      if (!runner) {
        runner = createBashRunner(
          await envController.resolveExecutionEnvForConversation(conversationId, cwd),
          ctx
        )
        bashRunners.set(runnerKey, runner)
      }
      return runner
    },
    evictRemoteTarget(targetId: string): void {
      const prefix = `${targetId}\u0000`
      for (const [key, runner] of bashRunners.entries()) {
        if (!key.startsWith(prefix)) continue
        runner.cancelAll()
        bashRunners.delete(key)
      }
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
    async syncWorkspaceTrust(ws: string) {
      customizationsCache.clear()
      await mcpController.sync(ws)
    },
    foreignMcpExtensionsFor: (ws) => [
      ...mcpController.foreignExtensionsFor(ws),
      ...disabledCodemodeExtensionFor(codemodeExtName, {
        userAgentDir: options.userAgentDir,
        workspacePath: localWorkspaceOf(ws),
        projectTrusted: isTrusted(localWorkspaceOf(ws)),
      }),
    ],
    searchWorkspaceFiles: (cwd, query, pageSize) => fileSearchPool.search(cwd, query, pageSize),
    closeFileSearches: () => fileSearchPool.closeAll(),
    installCodingTools() {
      if (options.tools === false) return
      registry.install(
        createOpenPiCodingTools({
          isRemoteConversation: async (id, read, hookCtx) =>
            (await envController.ensureState(id, read, hookCtx)).kind === 'remote',
        })
      )
    },
    async installBrowserTools() {
      const wiring = options.browserAgent
      if (!wiring || options.tools === false) return
      permissions.attachBrowserBridge(wiring.getBridge())
      registry.install(
        createBrowserToolsExtension({
          getBridge: wiring.getBridge,
          ask: wiring.ask,
          durableOriginGate: options.policy !== false,
          isRemoteConversation: async (id, read, hookCtx) =>
            (await resolveToolContext(id, read, hookCtx)).isRemote,
          watchRunSettled: wiring.watchRunSettled,
        })
      )
      const processor = await getImageProcessor()
      if (processor) registry.install(createFitImagesExtension(processor))
    },
    cancelAllBash() {
      for (const runner of bashRunners.values()) runner.cancelAll()
      bashRunners.clear()
    },
    clearCaches: () => customizationsCache.clear(),
  }
}
