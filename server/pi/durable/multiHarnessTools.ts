import type { Context } from '@earendil-works/chord/context'
import {
  defineExtension,
  hook,
  ToolTask,
  type DocumentReader,
  type Registry,
} from '@earendil-works/pi-durable'
import { createFitImagesExtension } from '@earendil-works/pi-durable/images/fit'
import type { ImageProcessor } from '@earendil-works/pi-durable/tools'
import { createOpenPiSettingsStore } from '../../services/settingsStore'
import { COCA_ARTIFACT_EXTENSION, createCocaArtifactExtension } from './artifacts'
import { createAskQuestionExtension } from './askQuestion'
import { createOpenPiCodingTools } from './codingTools'
import type { MultiHarnessEnvController } from './multiHarnessEnv'
import { resolveRegistryExtensions } from './multiHarnessMcp'
import type { MultiDurableHarnessOptions } from './multiHarnessTypes'
import { createOrchestratorExtension } from './orchestrator'
import { createCocaSearchExtension, COCA_SEARCH_EXTENSION } from './sessionSearch'
import { policyToolHooks } from './policy'
import type { ConversationPolicyState } from './policyDoc'
import { reviewToolHooks, type RemoteReviewReadResult } from './review'
import type { SubagentPreset, SubagentResolveContext } from './subagentAgents'
import { createSubagentsExtension } from './subagents'
import { ensureToolSearchInstalled, hasDeferredTools } from './toolSearch'
import type { DurableUiGateHookBridge } from './uiGate'
import { createWebToolsExtension, defaultFetchUrl } from './webTools'

/** Tool- and extension-installation helpers extracted from `multiHarnessSetup.ts` (zero `electron` imports). */

export function installPolicyAndReviewExtensions(params: {
  registry: Registry
  options: MultiDurableHarnessOptions
  hookBridge: DurableUiGateHookBridge
  resolveToolContext: (
    conversationId: number,
    read: DocumentReader,
    hookCtx: Context
  ) => Promise<{ workspacePath: string | null; isRemote: boolean; isGondolin?: boolean }>
  canonicalizeRemotePath: (
    conversationId: number,
    remotePath: string,
    hookCtx: Context
  ) => Promise<string | null>
  readRemoteFile: (
    conversationId: number,
    filePath: string,
    signal?: AbortSignal,
    hookCtx?: Context
  ) => Promise<RemoteReviewReadResult | null>
  onPolicyDocRead?: (conversationId: number, doc: ConversationPolicyState) => void
  resolveOwnerRootId?: (conversationId: number, ctx: Context) => Promise<number | undefined>
  resolveSubagentPresetReadonly?: (
    conversationId: number,
    presetName: string,
    read: DocumentReader,
    ctx: Context
  ) => Promise<boolean>
}): void {
  const {
    registry,
    options,
    hookBridge,
    resolveToolContext,
    canonicalizeRemotePath,
    readRemoteFile,
    onPolicyDocRead,
    resolveOwnerRootId,
    resolveSubagentPresetReadonly,
  } = params
  const unifiedReview = options.review
    ? {
        ...options.review,
        durableGate: hookBridge,
        resolveReviewContext: resolveToolContext,
        readRemoteFile,
      }
    : undefined

  if (options.policy !== false) {
    const wiring = typeof options.policy === 'object' ? options.policy : {}
    registry.install(
      defineExtension({
        name: 'coca.policy',
        hooks: [
          hook(
            ToolTask,
            policyToolHooks({
              ...wiring,
              durableGate: hookBridge,
              userAgentDir: options.userAgentDir,
              resolveAllowedReadRoots: options.resolveConversationReadOnlyDirs,
              requireWorkspaceScope: true,
              resolvePolicyContext: resolveToolContext,
              canonicalizeRemotePath,
              permissionStore: options.permissionStore,
              review: unifiedReview,
              isSandboxNetworkEgressEnabled: options.webTools?.isSandboxNetworkEgressEnabled,
              getWebSearchTarget: options.webTools?.getSearchTarget,
              onWebSearchApproved: options.webTools?.onSearchApproved,
              onPolicyDocRead,
              resolveOwnerRootId,
              resolveSubagentPresetReadonly,
            })
          ),
        ],
      })
    )
  } else if (unifiedReview) {
    registry.install(
      defineExtension({
        name: 'coca.review',
        hooks: [hook(ToolTask, reviewToolHooks(unifiedReview))],
      })
    )
  }
}

export function createMultiHarnessToolInstallers(deps: {
  registry: Registry
  options: MultiDurableHarnessOptions
  hookBridge: DurableUiGateHookBridge
  envController: MultiHarnessEnvController
  getImageProcessor: () => Promise<ImageProcessor | undefined>
}) {
  deps.registry.install(
    createOrchestratorExtension({
      onReadOnlyPhaseChange: (id, readOnly) =>
        deps.envController.syncOrchestratorReadOnly(id, readOnly),
    })
  )
  let webReloadGen = 0
  const installWebTools = async (): Promise<void> => {
    if (deps.options.tools === false) return
    const gen = ++webReloadGen
    const wiring = deps.options.webTools
    const includeSearch = wiring ? Boolean(await wiring.isSearchConfigured()) : false
    if (gen !== webReloadGen) return
    deps.registry.install(
      createWebToolsExtension({
        includeSearch,
        fetchUrl: wiring?.fetchUrl ?? defaultFetchUrl,
        searchWeb: wiring?.searchWeb,
      })
    )
  }
  return {
    async installCodingTools(): Promise<void> {
      if (deps.options.tools === false) return
      const processor = await deps.getImageProcessor()
      deps.registry.install(createAskQuestionExtension(deps.hookBridge))
      deps.registry.install(
        createOpenPiCodingTools({
          isRemoteConversation: async (id, read, hookCtx) => {
            const state = await deps.envController.ensureState(id, read, hookCtx)
            return state.kind === 'remote' || state.kind === 'gondolin'
          },
          images: processor,
        })
      )
      if (processor) deps.registry.install(createFitImagesExtension(processor))
      if (hasDeferredTools(deps.registry)) {
        ensureToolSearchInstalled(deps.registry, { userAgentDir: deps.options.userAgentDir })
      }
    },
    reloadWebTools: installWebTools,
    async installDesktopTools(): Promise<void> {
      if (deps.options.tools !== false && deps.options.sessionSearch) {
        deps.registry.install(createCocaSearchExtension(deps.options.sessionSearch))
      }
      if (deps.options.tools !== false && deps.options.artifactStore) {
        deps.registry.install(createCocaArtifactExtension(deps.options.artifactStore))
      }
      if (
        deps.options.tools !== false &&
        (deps.options.sessionSearch || deps.options.artifactStore) &&
        hasDeferredTools(deps.registry)
      ) {
        ensureToolSearchInstalled(deps.registry, { userAgentDir: deps.options.userAgentDir })
      }
      await installWebTools()
    },
  }
}

export function installSubagentsExtensionIfEnabled(params: {
  registry: Registry
  options: MultiDurableHarnessOptions
  isRemoteSub: (cwd?: string, sub?: SubagentResolveContext) => Promise<boolean>
  localWorkspaceOf: (cwd?: string | null) => string
  isTrusted: (cwd?: string) => boolean
  discoverPresets: (cwd?: string, sub?: SubagentResolveContext) => Promise<SubagentPreset[]>
  foreignExtensionsFor: (cwd: string, isGondolin?: boolean) => string[]
}): void {
  const { registry, options, isRemoteSub, localWorkspaceOf, isTrusted, discoverPresets } = params
  if (options.tools === false || options.subagents === false) return
  registry.install(
    createSubagentsExtension(
      discoverPresets,
      async (cwd, sub) => {
        const isolated = await isRemoteSub(cwd, sub)
        return resolveRegistryExtensions(registry, [
          ...params.foreignExtensionsFor(isolated ? '' : (cwd ?? ''), isolated),
          ...(options.artifactStore ? [COCA_ARTIFACT_EXTENSION] : []),
          ...(options.sessionSearch ? [COCA_SEARCH_EXTENSION] : []),
        ])
      },
      async (cwd, sub) => {
        if (!options.userAgentDir) return {}
        const remote = await isRemoteSub(cwd, sub)
        const ws = remote ? '' : localWorkspaceOf(cwd)
        return createOpenPiSettingsStore({
          agentDir: options.userAgentDir,
          cwd: ws || null,
          projectTrusted: !remote && isTrusted(ws),
        }).getSubagentsSettings()
      }
    )
  )
}
