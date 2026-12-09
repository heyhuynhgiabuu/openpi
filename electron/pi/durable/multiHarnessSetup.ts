import type { Context } from '@earendil-works/chord/context'
import {
  ToolTask,
  createRegistry,
  defineExtension,
  hook,
  type Registry,
} from '@earendil-works/pi-durable'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { createBashRunner, type BashRunner } from './bash'
import { installDurableCodemode } from './codemodeWiring'
import { discoverCustomizations, type DurableCustomizations } from './customizations'
import { createDurableExecutionEnv, type DurableExecutionEnvHandle } from './executionEnv'
import { installDurableMcp } from './mcpWiring'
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
  readonly executionEnv: DurableExecutionEnvHandle
  readonly diagnostics: CustomizationDiagnostic[]
  resolveCustomizations(cwd?: string): Promise<DurableCustomizations>
  bashRunnerFor(cwd: string): BashRunner
  installCodemode(): { close(): Promise<void> }
  installMcp(): Promise<(() => Promise<void>) | undefined>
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

  const isTrusted = (cwd?: string): boolean =>
    cwd ? (options.isWorkspaceTrusted?.(cwd) ?? false) : false

  async function resolveCustomizations(cwd?: string): Promise<DurableCustomizations> {
    const trusted = isTrusted(cwd)
    const key = `${cwd ?? ''}\u0000${trusted ? '1' : '0'}`
    const cached = customizationsCache.get(key)
    if (cached) return cached
    const found = await discoverCustomizations({
      userAgentDir: options.userAgentDir ?? '',
      workspacePath: cwd ?? null,
      projectTrusted: trusted,
    })
    customizationsCache.set(key, found)
    return found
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
          hook(ToolTask, policyToolHooks({ ...policyWiring, resolveWorkspace: workspaceOf })),
        ],
      })
    )
  }
  if (options.review) {
    registry.install(
      defineExtension({
        name: 'openpi.review',
        hooks: [
          hook(ToolTask, reviewToolHooks({ ...options.review, resolveWorkspace: workspaceOf })),
        ],
      })
    )
  }
  if (options.tools !== false && options.subagents !== false) {
    const presets = discoverSubagentPresets({ userAgentDir: options.userAgentDir })
    registry.install(createSubagentsExtension(presets))
  }

  const executionEnv = createDurableExecutionEnv({
    cwd: process.cwd(),
    remote: options.remote,
    useLocalDaemon: options.useLocalDaemon ?? true,
    onWarning: (message) => diagnostics.push({ type: 'warning', message }),
  })

  return {
    registry,
    executionEnv,
    diagnostics,
    resolveCustomizations,
    bashRunnerFor(cwd: string): BashRunner {
      let runner = bashRunners.get(cwd)
      if (!runner) {
        runner = createBashRunner(executionEnv.envForCwd(cwd), ctx)
        bashRunners.set(cwd, runner)
      }
      return runner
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
    cancelAllBash() {
      for (const runner of bashRunners.values()) runner.cancelAll()
      bashRunners.clear()
    },
    clearCaches() {
      customizationsCache.clear()
    },
  }
}
