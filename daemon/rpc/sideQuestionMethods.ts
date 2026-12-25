import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import type { SseHub } from '../../server/remote/sse'
import {
  createSideQuestionService,
  type SideQuestionHistoryTurn,
} from '../../server/services/sideQuestion'
import type { DurableMainHost } from '../../server/session/durableMainTypes'
import type { SessionIndexStore } from '../../server/session/sessionIndex'
import { sideQuestionAbortRequestSchema, sideQuestionAskRequestSchema } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { resolveAuthorizedCwd } from './authorizedCwd'
import { createRpcBuilders } from './configMethods'
import { durableSessionPath } from '../../server/session/durablePath'
import { isRegisteredDaemonConversation, isWorkspaceRegistered } from './registeredConversation'
import { RpcError, type RpcMethodSpec } from './types'

export interface DaemonSideQuestionDeps {
  readonly dataDir: string
  readonly agentDir: string
  readonly sessionIndex: SessionIndexStore
  readonly host: DurableMainHost
  readonly hub: Pick<SseHub, 'hasGlobalDeviceClient' | 'sendToDevice'>
  readonly getDb: () => SqliteDatabase | undefined
}

export interface DaemonSideQuestionController {
  readonly methods: ReadonlyArray<[string, RpcMethodSpec]>
  dropDevice(deviceId: number): void
  close(): void
}

const askRpcSchema = sideQuestionAskRequestSchema
  .extend({
    conversationId: z.number().int().positive().safe().optional(),
    cwd: z.string().min(1).optional(),
  })
  .strict()

function keyFor(deviceId: number, requestId: string): string {
  return `${deviceId}:${requestId}`
}

export function createDaemonSideQuestionController(
  deps: DaemonSideQuestionDeps
): DaemonSideQuestionController {
  const { mutate } = createRpcBuilders()
  const deviceRequests = new Map<number, Map<string, symbol>>()

  const service = createSideQuestionService({
    getModelsRuntime: () => deps.host.getModelsRuntime(),
    getActiveModelInfo: () => null,
    getActiveCwd: () => null,
    getAgentDir: () => deps.agentDir,
    getRecentTranscript: async () => [],
  })

  const trackKey = (deviceId: number, key: string, token: symbol): void => {
    let map = deviceRequests.get(deviceId)
    if (!map) {
      map = new Map<string, symbol>()
      deviceRequests.set(deviceId, map)
    }
    map.set(key, token)
  }

  const untrackKey = (deviceId: number, key: string, token?: symbol): void => {
    const map = deviceRequests.get(deviceId)
    if (!map) return
    if (token !== undefined && map.get(key) !== token) return
    map.delete(key)
    if (map.size === 0) deviceRequests.delete(deviceId)
  }

  const methods: ReadonlyArray<[string, RpcMethodSpec]> = [
    [
      'sideQuestion.ask',
      mutate(askRpcSchema, async (input, context) => {
        if (!deps.hub.hasGlobalDeviceClient(context.deviceId)) {
          throw new RpcError(409, 'sse_not_connected', 'Live event stream is not connected')
        }
        const { conversationId, cwd, ...baseRequest } = input
        let resolvedCwd: string | null = null
        let activeModel: { provider: string; modelId: string } | null = null
        let getRecentTranscript: () => Promise<SideQuestionHistoryTurn[]> = async () => []

        if (conversationId !== undefined) {
          const sessionPath = durableSessionPath(conversationId)
          const allowed = deps.sessionIndex.isAuthorizedDurableSession(sessionPath)
            ? (await deps.host.isConversationAuthorized(conversationId)) &&
              (await isWorkspaceRegistered(
                deps.sessionIndex.database,
                deps.sessionIndex.getDurableWorkspacePath(sessionPath)
              ))
            : await isRegisteredDaemonConversation(deps.sessionIndex, deps.host, conversationId)
          if (!allowed) {
            throw new RpcError(404, 'not_found', 'Conversation not found')
          }
          const meta = await deps.host.openConversationMeta(conversationId)
          resolvedCwd = meta.cwd
          activeModel = meta.model
            ? { provider: meta.model.provider, modelId: meta.model.id }
            : null
          getRecentTranscript = async () => {
            const page = await deps.host.getSessionHistoryPage(conversationId, { limit: 20 })
            const turns: SideQuestionHistoryTurn[] = []
            for (const msg of page.messages) {
              if ((msg.role === 'user' || msg.role === 'assistant') && msg.text.trim()) {
                turns.push({ role: msg.role, text: msg.text })
              }
            }
            return turns
          }
        } else if (cwd !== undefined) {
          if (isRemoteWorkspaceKey(cwd)) {
            const workspaces = await deps.sessionIndex.listWorkspaces()
            if (!workspaces.some((ws) => ws.path === cwd)) {
              throw new RpcError(403, 'workspace_not_allowed', 'Workspace is not authorized')
            }
            resolvedCwd = cwd
          } else {
            const authz = await resolveAuthorizedCwd(
              { dataDir: deps.dataDir, sessionIndex: deps.sessionIndex, db: deps.getDb() },
              cwd
            )
            resolvedCwd = authz.cwd
          }
        }

        // Re-check SSE presence after async auth awaits so revoked devices cannot start orphaned work.
        if (!deps.hub.hasGlobalDeviceClient(context.deviceId)) {
          throw new RpcError(409, 'sse_not_connected', 'Live event stream is not connected')
        }
        const key = keyFor(context.deviceId, baseRequest.requestId)
        const token = Symbol()
        trackKey(context.deviceId, key, token)
        void service
          .ask(
            baseRequest,
            (event) => deps.hub.sendToDevice(context.deviceId, 'side_question_event', event),
            { key, cwd: resolvedCwd, activeModel, getRecentTranscript }
          )
          .finally(() => untrackKey(context.deviceId, key, token))
        return { started: true }
      }),
    ],
    [
      'sideQuestion.abort',
      mutate(sideQuestionAbortRequestSchema.strict(), ({ requestId }, context) => {
        const key = keyFor(context.deviceId, requestId)
        const aborted = service.abort(key)
        untrackKey(context.deviceId, key)
        return { aborted }
      }),
    ],
  ]

  return {
    methods,
    dropDevice(deviceId: number): void {
      const map = deviceRequests.get(deviceId)
      if (!map) return
      deviceRequests.delete(deviceId)
      for (const key of map.keys()) service.abort(key)
    },
    close(): void {
      service.abortAll()
      deviceRequests.clear()
    },
  }
}
