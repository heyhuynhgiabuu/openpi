import type { Context } from '@earendil-works/chord/context'
import {
  ToolTask,
  createRegistry,
  defineExtension,
  hook,
  type DocumentReader,
  type Registry,
} from '@earendil-works/pi-durable'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../../src/lib/workspaceLocation'
import { createFitImagesExtension } from '@earendil-works/pi-durable/images/fit'
import { createNodePhotonImages } from '@earendil-works/pi-durable/images/node'
import type { ImageProcessor } from '@earendil-works/pi-durable/tools'
import { createBashRunner, type BashRunner } from './bash'
import { createBrowserToolsExtension } from './browserTools'
import { installDurableCodemode } from './codemodeWiring'
import { discoverCustomizations, type DurableCustomizations } from './customizations'
import { installDurableMcp } from './mcpWiring'
import {
  createMultiHarnessEnvController,
  effectiveAgentCwd,
  workspaceEnvStateFromKey,
  type MultiHarnessEnvController,
} from './multiHarnessEnv'
import type { MultiDurableHarnessOptions } from './multiHarnessTypes'
import { policyToolHooks } from './policy'
import { reviewToolHooks } from './review'
import { dynamicCustomizationsExtension } from './sections'
import { discoverSubagentPresets } from './subagentAgents'
import { createSubagentsExtension } from './subagents'

/**
 * Registry, dynamic per-workspace customizations cache, execution env, and bash runner pool
 * for `openMultiDurableHarness`. Zero `electron` or legacy SDK imports.
 */

export interface MultiHarnessEnvironment {
  readonly registry: Registry
  readonly envController: MultiHarnessEnvController
  readonly diagnostics: CustomizationDiagnostic[]
  resolveCustomizations(cwd?: string): Promise<DurableCustomizations>
  bashRunnerFor(conversationId: number, cwd: string): Promise<BashRunner>
  evictRemoteTarget(targetId: string): void
  installCodemode(): { close(): Promise<void> }
  installMcp(): Promise<(() => Promise<void>) | undefined>
  /** Memoized Photon processor; undefined when the WASM fails to load. */
  getImageProcessor(): Promise<ImageProcessor | undefined>
  /** Install `openpi.browser` tools + the fit-images hook when a bridge exists. */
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

  // One WASM load per app: shared by prompt-image fitting and fit-images hooks.
  let imageProcessorPromise: Promise<ImageProcessor | undefined> | undefined
  const getImageProcessor = (): Promise<ImageProcessor | undefined> => {
    imageProcessorPromise ??= createNodePhotonImages().then(
      (processor) => processor,
      (error) => {
        diagnostics.push({
          type: 'warning',
          message: `image processor unavailable: ${error instanceof Error ? error.message : String(error)}`,
        })
        return undefined
      }
    )
    return imageProcessorPromise
  }

  const isTrusted = (cwd?: string): boolean =>
    cwd && !isRemoteWorkspaceKey(cwd) ? (options.isWorkspaceTrusted?.(cwd) ?? false) : false

  const envController = createMultiHarnessEnvController({
    defaultCwd: process.cwd(),
    useLocalDaemon: options.useLocalDaemon ?? true,
    resolveSshTarget: options.resolveSshTarget,
    resolveRemoteBinary: options.resolveRemoteBinary,
    createRemoteEnv: options.createRemoteEnv,
    openRemoteTerminal: options.openRemoteTerminal,
    onWarning: (message) => diagnostics.push({ type: 'warning', message }),
  })

  async function resolveCustomizations(
    cwd?: string,
    meta?: { conversationId: number; read: DocumentReader; context: Context }
  ): Promise<DurableCustomizations> {
    let remote = Boolean(cwd && isRemoteWorkspaceKey(cwd))
    if (!remote && meta) {
      const state = await envController.ensureState(meta.conversationId, meta.read, meta.context)
      remote = state.kind === 'remote'
    }
    const trusted = remote ? false : isTrusted(cwd)
    const effectiveWorkspace = remote ? null : (cwd ?? null)
    const key = `${effectiveWorkspace ?? ''}\u0000${trusted ? '1' : '0'}`
    const cached = customizationsCache.get(key)
    if (cached) return cached
    const found = await discoverCustomizations({
      userAgentDir: options.userAgentDir ?? '',
      workspacePath: effectiveWorkspace,
      projectTrusted: trusted,
    })
    customizationsCache.set(key, found)
    return found
  }

  const resolveToolContext = async (
    conversationId: number,
    read: DocumentReader,
    hookCtx: Context
  ): Promise<{ workspacePath: string | null; isRemote: boolean }> => {
    const state = await envController.ensureState(conversationId, read, hookCtx)
    if (state.kind === 'remote') {
      return { workspacePath: state.remoteCwd, isRemote: true }
    }
    const ws = workspaceOf(conversationId)
    return { workspacePath: ws ? effectiveAgentCwd(ws) : null, isRemote: false }
  }

  const registry = createRegistry()
  if (options.userAgentDir) {
    registry.install(dynamicCustomizationsExtension(resolveCustomizations))
  }
  if (options.policy !== false) {
    const policyWiring = typeof options.policy === 'object' ? options.policy : {}
    registry.install(
      defineExtension({
        name: 'openpi.policy',
        hooks: [
          hook(
            ToolTask,
            policyToolHooks({
              ...policyWiring,
              resolvePolicyContext: resolveToolContext,
            })
          ),
        ],
      })
    )
  }
  if (options.review) {
    registry.install(
      defineExtension({
        name: 'openpi.review',
        hooks: [
          hook(
            ToolTask,
            reviewToolHooks({
              ...options.review,
              resolveReviewContext: resolveToolContext,
              readRemoteFile: (conversationId, filePath) =>
                envController.readRemoteFileForReview(conversationId, filePath, ctx),
            })
          ),
        ],
      })
    )
  }
  if (options.tools !== false && options.subagents !== false) {
    const presets = discoverSubagentPresets({ userAgentDir: options.userAgentDir })
    registry.install(createSubagentsExtension(presets))
  }

  return {
    registry,
    envController,
    diagnostics,
    getImageProcessor,
    resolveCustomizations,
    async bashRunnerFor(conversationId: number, cwd: string): Promise<BashRunner> {
      const state = envController.stateOf(conversationId) ?? workspaceEnvStateFromKey(cwd)
      const runnerKey =
        state.kind === 'remote' ? `${state.targetId}\u0000${state.remoteCwd}` : `local\u0000${cwd}`
      let runner = bashRunners.get(runnerKey)
      if (!runner) {
        const execEnv = await envController.resolveExecutionEnvForConversation(conversationId, cwd)
        runner = createBashRunner(execEnv, ctx)
        bashRunners.set(runnerKey, runner)
      }
      return runner
    },
    evictRemoteTarget(targetId: string): void {
      const prefix = `${targetId}\u0000`
      for (const [key, runner] of bashRunners.entries()) {
        if (key.startsWith(prefix)) {
          runner.cancelAll()
          bashRunners.delete(key)
        }
      }
      envController.evictTarget(targetId)
    },
    installCodemode() {
      return installDurableCodemode(registry, {
        enabled: options.codemode ?? options.tools !== false,
        userAgentDir: options.userAgentDir,
        projectTrusted: false,
      })
    },
    async installMcp() {
      if (!options.userAgentDir || options.tools === false) return undefined
      try {
        const mcp = await installDurableMcp(
          registry,
          { agentDir: options.userAgentDir, workspacePath: '', projectTrusted: false },
          diagnostics
        )
        return mcp.close
      } catch (error) {
        diagnostics.push({
          type: 'warning',
          message: `MCP init skipped: ${error instanceof Error ? error.message : String(error)}`,
        })
        return undefined
      }
    },
    async installBrowserTools() {
      const wiring = options.browserAgent
      if (!wiring || options.tools === false) return
      registry.install(
        createBrowserToolsExtension({
          getBridge: wiring.getBridge,
          ask: wiring.ask,
          isRemoteConversation: async (conversationId, read, hookCtx) =>
            (await resolveToolContext(conversationId, read, hookCtx)).isRemote,
          watchRunSettled: wiring.watchRunSettled,
        })
      )
      // Screenshots reach the model as image content; fit them to the model's
      // limits before commit (MCP image tools benefit too).
      const processor = await getImageProcessor()
      if (processor) registry.install(createFitImagesExtension(processor))
    },
    cancelAllBash() {
      for (const runner of bashRunners.values()) runner.cancelAll()
      bashRunners.clear()
    },
    clearCaches() {
      customizationsCache.clear()
    },
  }
}
