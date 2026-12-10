import type { IpcMain, WebContents } from 'electron'
import {
  IPC,
  sideQuestionAbortRequestSchema,
  sideQuestionAskRequestSchema,
  type SideQuestionEvent,
} from '../../src/lib/ipc'
import type { DurableMainHost } from '../session/durableMainHost'
import { parseDurableSessionPath } from '../session/durablePath'
import { createSideQuestionService, type SideQuestionHistoryTurn } from '../services/sideQuestion'

interface SideQuestionIpcDeps {
  ipcMain: IpcMain
  getDurableMainHost: () => DurableMainHost | null
  getActiveCwd: () => string | null
  getActiveSessionFile: () => string | null
  getAgentDir: () => string
}

export function registerSideQuestionIpc(deps: SideQuestionIpcDeps): void {
  const service = createSideQuestionService({
    getModelsRuntime: async () => {
      const host = deps.getDurableMainHost()
      if (!host) throw new Error('Durable runtime host is not initialized')
      return host.getModelsRuntime()
    },
    getActiveModelInfo: () => deps.getDurableMainHost()?.getActiveModelInfo() ?? null,
    getActiveCwd: deps.getActiveCwd,
    getAgentDir: deps.getAgentDir,
    getRecentTranscript: async (): Promise<SideQuestionHistoryTurn[]> => {
      const sessionFile = deps.getActiveSessionFile()
      const durableId = sessionFile ? parseDurableSessionPath(sessionFile) : null
      if (durableId === null) return []
      const page = await deps.getDurableMainHost()?.getSessionHistoryPage(durableId, { limit: 20 })
      if (!page) return []
      const turns: SideQuestionHistoryTurn[] = []
      for (const msg of page.messages) {
        if ((msg.role === 'user' || msg.role === 'assistant') && msg.text.trim()) {
          turns.push({ role: msg.role, text: msg.text })
        }
      }
      return turns
    },
  })

  const boundSenders = new WeakSet<WebContents>()

  deps.ipcMain.handle(IPC.SIDE_QUESTION_ASK, async (event, raw: unknown) => {
    const request = sideQuestionAskRequestSchema.parse(raw)
    const sender = event.sender
    if (!boundSenders.has(sender)) {
      boundSenders.add(sender)
      sender.once('destroyed', () => service.abortAll())
    }
    const emit = (payload: SideQuestionEvent) => {
      if (!sender.isDestroyed()) sender.send(IPC.SIDE_QUESTION_EVENT, payload)
    }
    void service.ask(request, emit)
    return { started: true }
  })

  deps.ipcMain.handle(IPC.SIDE_QUESTION_ABORT, (_event, raw: unknown) => {
    const { requestId } = sideQuestionAbortRequestSchema.parse(raw)
    return { aborted: service.abort(requestId) }
  })
}
