import type { IpcMain } from 'electron'
import {
  IPC,
  saveWebSearchConfigRequestSchema,
  webToolsMutationResultSchema,
  webToolsStatusSchema,
  type WebToolsMutationResult,
  type WebToolsStatus,
} from '../../src/lib/ipc'
import type { DurableMainHost } from '../session/durableMainTypes'

export interface WebToolsIpcDeps {
  ipcMain: IpcMain
  getDurableMainHost?: () => DurableMainHost | null
}

function errorResult(error: unknown): WebToolsMutationResult {
  return webToolsMutationResultSchema.parse({
    ok: false,
    error: error instanceof Error ? error.message : 'Failed to update web search settings.',
  })
}

async function readStatus(host: DurableMainHost): Promise<WebToolsStatus> {
  const store = await host.getWebSearchStore()
  const search = await store.getStatus()
  return webToolsStatusSchema.parse({ fetchEnabled: true, search })
}

export function registerWebToolsIpc(deps: WebToolsIpcDeps): void {
  deps.ipcMain.handle(IPC.GET_WEB_TOOLS_STATUS, async (): Promise<WebToolsStatus> => {
    const host = deps.getDurableMainHost?.()
    if (!host) {
      return webToolsStatusSchema.parse({
        fetchEnabled: true,
        search: {
          provider: 'none',
          configured: false,
          hasApiKey: false,
          searxngUrl: null,
          cipherAvailable: false,
        },
      })
    }
    return readStatus(host)
  })

  deps.ipcMain.handle(
    IPC.SAVE_WEB_SEARCH_CONFIG,
    async (_event, raw: unknown): Promise<WebToolsMutationResult> => {
      const input = saveWebSearchConfigRequestSchema.parse(raw)
      const host = deps.getDurableMainHost?.()
      if (!host) return errorResult(new Error('Host unavailable.'))
      try {
        const store = await host.getWebSearchStore()
        const search = await store.saveConfig(input)
        await host.reloadWebTools()
        return webToolsMutationResultSchema.parse({
          ok: true,
          status: webToolsStatusSchema.parse({ fetchEnabled: true, search }),
        })
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  deps.ipcMain.handle(IPC.CLEAR_WEB_SEARCH_CONFIG, async (): Promise<WebToolsMutationResult> => {
    const host = deps.getDurableMainHost?.()
    if (!host) return errorResult(new Error('Host unavailable.'))
    try {
      const store = await host.getWebSearchStore()
      const search = await store.clear()
      await host.reloadWebTools()
      return webToolsMutationResultSchema.parse({
        ok: true,
        status: webToolsStatusSchema.parse({ fetchEnabled: true, search }),
      })
    } catch (error) {
      return errorResult(error)
    }
  })
}
