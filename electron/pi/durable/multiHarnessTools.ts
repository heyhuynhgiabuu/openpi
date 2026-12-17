import type { Context } from '@earendil-works/chord/context'
import type * as pi from '@earendil-works/pi-durable'
import { createFitImagesExtension } from '@earendil-works/pi-durable/images/fit'
import type { ImageProcessor } from '@earendil-works/pi-durable/tools'
import { createBrowserToolsExtension } from './browserTools'
import { createOpenPiCodingTools } from './codingTools'
import type { MultiHarnessEnvController } from './multiHarnessEnv'
import type { HarnessPermissionController } from './multiHarnessPermissions'
import type { MultiDurableHarnessOptions } from './multiHarnessTypes'

/** Tool-installation helpers extracted from `multiHarnessSetup.ts` (zero `electron` imports). */

export function createMultiHarnessToolInstallers(deps: {
  registry: pi.Registry
  options: MultiDurableHarnessOptions
  envController: MultiHarnessEnvController
  permissions: HarnessPermissionController
  getImageProcessor: () => Promise<ImageProcessor | undefined>
  resolveToolContext: (
    conversationId: number,
    read: pi.DocumentReader,
    hookCtx: Context
  ) => Promise<{ workspacePath: string | null; isRemote: boolean }>
}) {
  return {
    installCodingTools(): void {
      if (deps.options.tools === false) return
      deps.registry.install(
        createOpenPiCodingTools({
          isRemoteConversation: async (id, read, hookCtx) =>
            (await deps.envController.ensureState(id, read, hookCtx)).kind === 'remote',
        })
      )
    },
    async installBrowserTools(): Promise<void> {
      const wiring = deps.options.browserAgent
      if (!wiring || deps.options.tools === false) return
      deps.permissions.attachBrowserBridge(wiring.getBridge())
      deps.registry.install(
        createBrowserToolsExtension({
          getBridge: wiring.getBridge,
          ask: wiring.ask,
          durableOriginGate: deps.options.policy !== false,
          isRemoteConversation: async (id, read, hookCtx) =>
            (await deps.resolveToolContext(id, read, hookCtx)).isRemote,
          watchRunSettled: wiring.watchRunSettled,
        })
      )
      const processor = await deps.getImageProcessor()
      if (processor) deps.registry.install(createFitImagesExtension(processor))
    },
  }
}
