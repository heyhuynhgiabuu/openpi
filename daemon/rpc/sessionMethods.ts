import { z } from 'zod'
import { sessionListOptionsSchema } from '../../src/lib/ipc'
import { createConversationCreateLimiter } from '../../server/remote/daemonHandlers'
import { BackgroundOpError } from '../../server/session/durableBackgroundOps'
import type { DurableMainHost } from '../../server/session/durableMainTypes'
import { durableSessionPath } from '../../server/session/durablePath'
import type { SessionIndexStore } from '../../server/session/sessionIndex'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type { DaemonUiEventController } from '../runtimeUiEvents'
import { validateLocalWorkspacePath } from '../workspaceGuard'
import {
  isRegisteredDaemonConversation,
  isRegisteredDurableSession,
} from './registeredConversation'
import { createDurableLifecycleHandlers } from './sessionLifecycle'
import { buildCreateWorktreeSessionMethod } from './sessionWorktree'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

export interface SessionRpcDeps {
  readonly dataDir: string
  readonly version: string
  readonly worktreeStoreDir?: string
  readonly sessionIndex: SessionIndexStore
  readonly host: DurableMainHost
  readonly uiEvents: DaemonUiEventController
  readonly isControlEnabled: () => boolean
  readonly onSessionIndexChanged: () => void
  readonly onNotificationsChanged: () => Promise<void>
  readonly onConversationDeleted?: (conversationId: number) => void
}

const convIdSchema = z.number().int().positive().safe()
const sessionPathsSchema = z.object({ paths: z.array(z.string().min(1)).min(1).max(200) }).strict()

async function assertRegisteredWorkspace(deps: SessionRpcDeps, rawCwd: string): Promise<string> {
  if (isRemoteWorkspaceKey(rawCwd)) {
    const registered = await deps.sessionIndex.listWorkspaces()
    if (!registered.some((ws) => ws.path === rawCwd)) {
      throw new RpcError(403, 'workspace_not_allowed', 'Workspace is not registered')
    }
    return rawCwd
  }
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

export function buildSessionRpcMethods(
  deps: SessionRpcDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const createLimiter = createConversationCreateLimiter()
  const lifecycle = createDurableLifecycleHandlers(deps)
  const read = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'read', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })
  const mutate = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'mutate', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })
  const admin = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'admin', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })
  const requireReadable = async (conversationId: number) => {
    if (!(await isRegisteredDaemonConversation(deps.sessionIndex, deps.host, conversationId))) {
      throw new RpcError(404, 'not_found')
    }
  }

  return [
    ['app.info', read(z.object({}).strict(), () => ({ name: 'Coca', version: deps.version }))],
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
      admin(
        z.object({ cwd: z.string().min(1), trusted: z.boolean() }).strict(),
        async ({ cwd, trusted }) => {
          const canonical = await assertRegisteredWorkspace(deps, cwd)
          const res = await deps.sessionIndex.setWorkspaceTrust(canonical, trusted)
          await deps.host.onWorkspaceTrustChanged(canonical)
          for (const wt of deps.sessionIndex.listLiveWorktreePathsForRoot(canonical)) {
            await deps.host.onWorkspaceTrustChanged(wt)
          }
          return res
        }
      ),
    ],
    [
      'sessions.list',
      read(sessionListOptionsSchema, (options) =>
        deps.sessionIndex.listSessions(options, undefined, undefined, {
          registeredWorkspacesOnly: true,
        })
      ),
    ],
    [
      'sessions.listArchived',
      read(z.object({}).strict(), () =>
        deps.sessionIndex.listArchivedDurableSessions({ registeredWorkspacesOnly: true })
      ),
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
      read(
        z.object({ conversationId: convIdSchema, requireActive: z.boolean().optional() }).strict(),
        async ({ conversationId, requireActive }) => {
          await requireReadable(conversationId)
          if (
            requireActive &&
            deps.sessionIndex.isDurableSessionArchivedOrDeleted(durableSessionPath(conversationId))
          ) {
            throw new RpcError(404, 'not_found', 'Conversation is archived or deleted')
          }
          return deps.host.openConversationMeta(conversationId)
        }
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
            executionBackend: z.enum(['local', 'gondolin']).optional(),
          })
          .strict(),
        async (input, ctx) => {
          if (!createLimiter.tryAcquire(ctx.deviceId)) {
            throw new RpcError(429, 'rate_limited', 'Too many sessions created recently')
          }
          if (input.executionBackend === 'gondolin' && isRemoteWorkspaceKey(input.cwd)) {
            throw new RpcError(
              400,
              'remote_gondolin_unsupported',
              'Gondolin micro-VM backend is not supported for remote SSH workspaces'
            )
          }
          const canonical = await assertRegisteredWorkspace(deps, input.cwd)
          try {
            return await deps.host.createBackgroundConversation({
              cwd: canonical,
              model: input.model,
              thinkingLevel: input.thinkingLevel,
              executionBackend: input.executionBackend,
            })
          } catch (error) {
            if (error instanceof BackgroundOpError) throw error
            throw new RpcError(400, 'create_failed', 'Failed to create conversation')
          }
        }
      ),
    ],
    buildCreateWorktreeSessionMethod(deps, createLimiter, assertRegisteredWorkspace),
    [
      'sessions.rename',
      mutate(
        z.object({ conversationId: convIdSchema, name: z.string().max(200) }).strict(),
        async ({ conversationId, name }) => {
          if (!(await isRegisteredDurableSession(deps.sessionIndex, conversationId))) {
            throw new RpcError(404, 'not_found')
          }
          return deps.host.renameConversation(conversationId, name)
        }
      ),
    ],
    ['sessions.archive', mutate(sessionPathsSchema, ({ paths }) => lifecycle.archive(paths))],
    ['sessions.unarchive', mutate(sessionPathsSchema, ({ paths }) => lifecycle.unarchive(paths))],
    ['sessions.delete', mutate(sessionPathsSchema, ({ paths }) => lifecycle.remove(paths))],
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
          await requireReadable(conversationId)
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
            beforeEntryId: z.number().int().positive().safe(),
            limit: z.number().int().positive().max(200).optional(),
          })
          .strict(),
        async ({ conversationId, beforeEntryId, limit }) => {
          await requireReadable(conversationId)
          return deps.host.loadOlderEntries(conversationId, beforeEntryId, limit)
        }
      ),
    ],
    [
      'sessions.tree',
      read(
        z.object({ conversationId: convIdSchema, leafId: z.string().optional() }).strict(),
        async ({ conversationId, leafId }) => {
          await requireReadable(conversationId)
          return deps.host.getSessionTree(conversationId, leafId)
        }
      ),
    ],
    [
      'sessions.trajectory',
      read(
        z.object({ conversationId: convIdSchema, leafId: z.string().optional() }).strict(),
        async ({ conversationId, leafId }) => {
          await requireReadable(conversationId)
          return deps.host.getSessionTrajectory(conversationId, leafId)
        }
      ),
    ],
    [
      'sessions.stats',
      read(z.object({ conversationId: convIdSchema }).strict(), async ({ conversationId }) => {
        await requireReadable(conversationId)
        return deps.host.getConversationStats(conversationId)
      }),
    ],
  ]
}
