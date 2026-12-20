import type { Registry } from '@earendil-works/pi-durable'
import { ToolTask, defineExtension, hook } from '@earendil-works/pi-durable'
import { createFitImagesExtension } from '@earendil-works/pi-durable/images/fit'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { createOpenPiCodingTools } from './codingTools'
import { createMemoizedPiImages } from './inputImages'
import {
  ensureToolSearchInstalled,
  hasDeferredTools,
  type ToolSearchSettingsOptions,
} from './toolSearch'
import { loadCustomizationsExtension } from './sections'
import type { DurableCustomizations } from './customizations'
import { createBrowserToolsExtension } from './browserTools'
import { policyToolHooks } from './policy'
import { reviewToolHooks } from './review'
import { createOpenPiSettingsStore } from '../../services/settingsStore'
import { discoverSubagentPresets } from './subagentAgents'
import { createSubagentsExtension } from './subagents'
import type { SshTarget } from './executionEnv'
import type { DurableBrowserAgentWiring, DurablePolicyWiring, DurableReviewWiring } from './types'

/**
 * The extensions an open installs before the harness exists, and the customizations they came from.
 *
 * Split out of `harness.ts` for size, and because it is one concern: parity with the SDK path.
 * Customizations render as prompt sections; the policy gate mirrors the desktop protected-path and
 * high-risk gates Electron main applies on the SDK path.
 */
export interface PreparedRegistry {
  /** Undefined when the caller gave no agent dir, which `/`-templates and prompts need. */
  customizations?: DurableCustomizations
  /** Warnings to surface; never a reason to fail the open. */
  diagnostics: CustomizationDiagnostic[]
}

/** Install the parity extensions into `registry` and report what loading them found. */
export async function prepareRegistry(
  registry: Registry,
  options: {
    userAgentDir?: string
    workspacePath?: string | null
    projectTrusted?: boolean
    tools?: boolean
    subagents?: boolean
    policy?: boolean | DurablePolicyWiring
    review?: DurableReviewWiring
    browserAgent?: DurableBrowserAgentWiring
    remote?: SshTarget
  }
): Promise<PreparedRegistry> {
  const diagnostics: CustomizationDiagnostic[] = []
  let customizations: DurableCustomizations | undefined
  if (options.userAgentDir) {
    const loaded = await loadCustomizationsExtension({
      userAgentDir: options.userAgentDir,
      workspacePath: options.workspacePath,
      projectTrusted: options.projectTrusted,
    })
    registry.install(loaded.extension)
    customizations = loaded.found
    diagnostics.push(...loaded.found.diagnostics)
  }
  if (options.policy !== false) {
    const policyWiring = typeof options.policy === 'object' ? options.policy : {}
    registry.install(
      defineExtension({
        name: 'openpi.policy',
        hooks: [
          hook(
            ToolTask,
            policyToolHooks({ ...policyWiring, workspacePath: options.workspacePath })
          ),
        ],
      })
    )
  }
  // Separate extension on purpose: policy guards protected paths/shell, review guards diffs.
  // Installed only when the caller passes wiring, so the gate stays off unless the user opted in.
  if (options.review) {
    registry.install(
      defineExtension({
        name: 'openpi.review',
        hooks: [
          hook(
            ToolTask,
            reviewToolHooks({ ...options.review, workspacePath: options.workspacePath })
          ),
        ],
      })
    )
  }
  if (options.tools !== false && options.subagents !== false) {
    const presets = discoverSubagentPresets({
      userAgentDir: options.userAgentDir,
      workspacePath: options.workspacePath,
      projectTrusted: options.projectTrusted,
    })
    const settingsFor = options.userAgentDir
      ? () =>
          createOpenPiSettingsStore({
            agentDir: options.userAgentDir ?? '',
            cwd: options.remote ? null : (options.workspacePath ?? null),
            projectTrusted: options.projectTrusted === true && !options.remote,
          }).getSubagentsSettings()
      : undefined
    registry.install(createSubagentsExtension(presets, undefined, settingsFor))
  }
  if (options.browserAgent) {
    const wiring = options.browserAgent
    registry.install(
      createBrowserToolsExtension({
        getBridge: wiring.getBridge,
        ask: wiring.ask,
        isRemoteConversation: async () => options.remote !== undefined,
      })
    )
  }
  return { customizations, diagnostics }
}

export async function installSingleHarnessCodingTools(
  registry: Registry,
  isRemote: boolean,
  diagnostics: CustomizationDiagnostic[],
  toolSearchOptions: ToolSearchSettingsOptions = {}
): Promise<void> {
  const processor = await createMemoizedPiImages((message) =>
    diagnostics.push({ type: 'warning', message })
  )()
  registry.install(
    createOpenPiCodingTools({
      isRemoteConversation: async () => isRemote,
      images: processor,
    })
  )
  if (processor) registry.install(createFitImagesExtension(processor))
  if (hasDeferredTools(registry)) ensureToolSearchInstalled(registry, toolSearchOptions)
}
