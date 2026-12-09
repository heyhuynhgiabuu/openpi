import type { IpcMain } from 'electron'
import {
  conversationViewLoadOlderRequestSchema,
  conversationViewSubscribeRequestSchema,
  conversationViewUnsubscribeRequestSchema,
  IPC,
} from '../../src/lib/ipc'
import type { DurableMainHost } from '../session/durableMainHost'

export function registerConversationViewIpc(deps: {
  ipcMain: IpcMain
  getDurableMainHost: () => DurableMainHost | null
}): void {
  deps.ipcMain.handle(IPC.CONVERSATION_VIEW_SUBSCRIBE, async (event, raw: unknown) => {
    const { conversationId } = conversationViewSubscribeRequestSchema.parse(raw)
    const host = deps.getDurableMainHost()
    if (!host) throw new Error('Durable runtime host is not initialized')
    return host.subscribeConversationView(conversationId, event.sender)
  })

  deps.ipcMain.handle(IPC.CONVERSATION_VIEW_UNSUBSCRIBE, async (event, raw: unknown) => {
    const { conversationId } = conversationViewUnsubscribeRequestSchema.parse(raw)
    await deps.getDurableMainHost()?.unsubscribeConversationView(conversationId, event.sender.id)
  })

  deps.ipcMain.handle(IPC.CONVERSATION_VIEW_LOAD_OLDER, async (_event, raw: unknown) => {
    const { conversationId, beforeEntryId, limit } =
      conversationViewLoadOlderRequestSchema.parse(raw)
    const host = deps.getDurableMainHost()
    if (!host) throw new Error('Durable runtime host is not initialized')
    return host.loadOlderEntries(conversationId, beforeEntryId, limit)
  })
}
