import { z } from 'zod'
import { sessionListOptionsSchema } from '../../src/lib/ipc'
import { createConversationCreateLimiter } from '../../electron/remote/daemonHandlers'
import { BackgroundOpError } from '../../electron/session/durableBackgroundOps'
import type { DurableMainHost } from '../../electron/session/durableMainTypes'
import type { SessionIndexStore } from '../../electron/session/sessionIndex'
import type { DaemonUiEventController } from '../runtimeUiEvents'
import { validateLocalWorkspacePath } from '../workspaceGuard'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

export interface SessionRpcDeps {
  readonly dataDir: string
  readonly version: string
  readonly sessionIndex: SessionIndexStore
  readonly host: DurableMainHost
  readonly uiEvents: DaemonUiEventController
  readonly isControlEnabled: () => boolean
  readonly onSessionIndexChanged: () => void
}

const convIdSchema = z.number().int().positive()
const sessionPathsSchema = z.object({ paths: z.array(z.string().min(1)).min(1).max(200) }).strict()

async function assertRegisteredWorkspace(deps: SessionRpcDeps, rawCwd: string): Promise<string> {
  let canonical: string
  try {
    canonical = validateLocalWorkspacePath(rawCwd, deps.dataDir)
  } catch {
    throw new RpcError(403, 'workspace_not_allowed', 'Workspace is not allowed')
  }
  const registered = await deps.sessionIndex.listWorkspaces()
  if (!registered.some((ws) => ws.path === canonical)) {
    throw new RpcError(403, 'workspace_not_allowed', 'Workspace is not registered')
  }
  return canonical
}

function assertDurablePaths(paths: readonly string[]): number[] {
  const ids: number[] = []
  for (const sessionPath of paths) {
    const match = /^durable:\/\/([1-9]\d*)$/.exec(sessionPath)
    if (!match) {
      throw new RpcError(400, 'invalid_session_path', 'Only durable session paths allowed')
    }
    ids.push(Number(match[1]))
  }
  return ids
}

export function buildSessionRpcMethods(
  deps: SessionRpcDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const createLimiter = createConversationCreateLimiter()
  const read = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'read', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })
  const mutate = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'mutate', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })

  return [
    ['app.info', read(z.object({}).strict(), () => ({ name: 'OpenPi', version: deps.version }))],
    [
      'app.capabilities',
      read(z.object({}).strict(), () => ({
        controlEnabled: deps.isControlEnabled(),
        hasActiveSession: false,
        browserAvailable: false,
        multiSession: true,
        canRevealFile: false,
        isHeadlessDaemon: true,
      })),
    ],
    ['workspaces.list', read(z.object({}).strict(), () => deps.sessionIndex.listWorkspaces())],
    [
      'workspaces.getTrust',
      read(z.object({ cwd: z.string().min(1) }).strict(), async ({ cwd }) => {
        const canonical = await assertRegisteredWorkspace(deps, cwd)
        return {
          cwd: canonical,
          trusted: deps.sessionIndex.isWorkspaceTrusted(canonical),
          mismatchKinds: deps.sessionIndex.getWorkspaceTrustMismatch(canonical),
        }
      }),
    ],
    [
      'workspaces.setTrust',
      mutate(
        z.object({ cwd: z.string().min(1), trusted: z.boolean() }).strict(),
        async ({ cwd, trusted }) => {
          const canonical = await assertRegisteredWorkspace(deps, cwd)
          const res = await deps.sessionIndex.setWorkspaceTrust(canonical, trusted)
          await deps.host.onWorkspaceTrustChanged(canonical)
          return res
        }
      ),
    ],
    [
      'sessions.list',
      read(sessionListOptionsSchema, (options) => deps.sessionIndex.listSessions(options)),
    ],
    [
      'sessions.listArchived',
      read(z.object({}).strict(), () => deps.sessionIndex.listArchivedDurableSessions()),
    ],
    [
      'sessions.defaultDefaults',
      read(z.object({ cwd: z.string().min(1).optional() }).strict(), async ({ cwd }) => {
        const safeCwd = cwd ? await assertRegisteredWorkspace(deps, cwd) : undefined
        return deps.host.resolveDefaultSession(safeCwd)
      }),
    ],
    [
      'sessions.slashCommands',
      read(z.object({ cwd: z.string().min(1).optional() }).strict(), async ({ cwd }) => {
        const safeCwd = cwd ? await assertRegisteredWorkspace(deps, cwd) : undefined
        return deps.host.listSlashCommands(safeCwd)
      }),
    ],
    [
      'sessions.openMeta',
      read(z.object({ conversationId: convIdSchema }).strict(), ({ conversationId }) =>
        deps.host.openConversationMeta(conversationId)
      ),
    ],
    [
      'sessions.create',
      mutate(
        z
          .object({
            cwd: z.string().trim().min(1).max(4096),
            model: z
              .object({
                provider: z.string().trim().min(1).max(128),
                modelId: z.string().trim().min(1).max(256),
              })
              .strict()
              .optional(),
            thinkingLevel: z.string().trim().min(1).max(32).optional(),
          })
          .strict(),
        async (input, ctx) => {
          if (!createLimiter.tryAcquire(ctx.deviceId)) {
            throw new RpcError(429, 'rate_limited', 'Too many sessions created recently')
          }
          const canonical = await assertRegisteredWorkspace(deps, input.cwd)
          try {
            return await deps.host.createBackgroundConversation({
              cwd: canonical,
              model: input.model,
              thinkingLevel: input.thinkingLevel,
            })
          } catch (error) {
            if (error instanceof BackgroundOpError) throw error
            throw new RpcError(
              400,
              'create_failed',
              error instanceof Error ? error.message : 'Failed'
            )
          }
        }
      ),
    ],
    [
      'sessions.rename',
      mutate(
        z.object({ conversationId: convIdSchema, name: z.string().max(200) }).strict(),
        ({ conversationId, name }) => deps.host.renameConversation(conversationId, name)
      ),
    ],
    [
      'sessions.archive',
      mutate(sessionPathsSchema, async ({ paths }) => {
        assertDurablePaths(paths)
        const updated = await deps.sessionIndex.markDurableSessionsArchived(
          paths,
          new Date().toISOString()
        )
        deps.onSessionIndexChanged()
        return { updated }
      }),
    ],
    [
      'sessions.unarchive',
      mutate(sessionPathsSchema, async ({ paths }) => {
        assertDurablePaths(paths)
        const updated = await deps.sessionIndex.markDurableSessionsArchived(paths, null)
        deps.onSessionIndexChanged()
        return { updated }
      }),
    ],
    [
      'sessions.delete',
      mutate(sessionPathsSchema, async ({ paths }) => {
        const ids = assertDurablePaths(paths)
        for (const id of ids) await deps.host.abortConversation(id)
        const deleted = await deps.sessionIndex.markDurableSessionsDeleted(
          paths,
          new Date().toISOString()
        )
        deps.onSessionIndexChanged()
        return { deleted }
      }),
    ],
    [
      'sessions.history',
      read(
        z
          .object({
            conversationId: convIdSchema,
            limit: z.number().int().positive().max(200).optional(),
            beforeEntryId: z.string().min(1).optional(),
          })
          .strict(),
        async ({ conversationId, limit, beforeEntryId }) => {
          if (!(await deps.host.isConversationAuthorized(conversationId))) {
            throw new RpcError(404, 'not_found')
          }
          return deps.host.getSessionHistoryPage(conversationId, { limit, beforeEntryId })
        }
      ),
    ],
    [
      'sessions.loadOlder',
      read(
        z
          .object({
            conversationId: convIdSchema,
            beforeEntryId: z.number().int().positive(),
            limit: z.number().int().positive().max(200).optional(),
          })
          .strict(),
        async ({ conversationId, beforeEntryId, limit }) => {
          if (!(await deps.host.isConversationAuthorized(conversationId))) {
            throw new RpcError(404, 'not_found')
          }
          return deps.host.loadOlderEntries(conversationId, beforeEntryId, limit)
        }
      ),
    ],
    [
      'sessions.tree',
      read(
        z.object({ conversationId: convIdSchema, leafId: z.string().optional() }).strict(),
        async ({ conversationId, leafId }) => {
          if (!(await deps.host.isConversationAuthorized(conversationId))) {
            throw new RpcError(404, 'not_found')
          }
          return deps.host.getSessionTree(conversationId, leafId)
        }
      ),
    ],
    [
      'sessions.trajectory',
      read(
        z.object({ conversationId: convIdSchema, leafId: z.string().optional() }).strict(),
        async ({ conversationId, leafId }) => {
          if (!(await deps.host.isConversationAuthorized(conversationId))) {
            throw new RpcError(404, 'not_found')
          }
          return deps.host.getSessionTrajectory(conversationId, leafId)
        }
      ),
    ],
    [
      'sessions.stats',
      read(z.object({ conversationId: convIdSchema }).strict(), ({ conversationId }) =>
        deps.host.getConversationStats(conversationId)
      ),
    ],
  ]
}
