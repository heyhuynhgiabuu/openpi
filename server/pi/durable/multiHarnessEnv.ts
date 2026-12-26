import type { Context } from '@earendil-works/chord/context'
import type {
  ConversationRecord,
  DocumentReader,
  EnvTarget,
  Harness,
  Tx,
} from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import { parseWorkspaceLocation } from '../../../src/lib/workspaceLocation'
import { createGondolinExecutionEnv } from './gondolinEnv'
import { attachGondolinOrchestratorWatch } from './gondolinVm'
import { conversationIdOf } from './ids'
import { isSplitOrchestrator, OrchestratorDoc } from './orchestratorDoc'
import { ConversationPolicyDoc } from './policyDoc'
import type { RemoteReviewReadResult } from './review'
import {
  canonicalizeRemoteEnvPath,
  createMultiExecutionEnvManager,
  WorkspaceEnvDoc,
  type MultiExecutionEnvManager,
  type MultiExecutionEnvOptions,
  type WorkspaceEnvState,
} from './remoteEnvManager'
import { createSandboxedExecutionEnv } from './sandboxedEnv'

const MAX_REVIEW_REMOTE_BYTES = 512 * 1024

export interface MultiHarnessEnvController {
  readonly manager: MultiExecutionEnvManager
  isRemote(conversationId: number): boolean
  isGondolin(conversationId: number): boolean
  stateOf(conversationId: number): WorkspaceEnvState | undefined
  ensureState(
    conversationId: number,
    read: DocumentReader,
    ctx: Context
  ): Promise<WorkspaceEnvState>
  hydrateFromWorkspaceKey(conversationId: number, workspaceKey: string): WorkspaceEnvState
  persistWorkspaceEnv(
    harness: Harness,
    conversationId: number,
    workspaceKey: string,
    ctx: Context,
    executionBackend?: 'local' | 'gondolin'
  ): Promise<void>
  inheritOnCreate(tx: Tx, conversation: ConversationRecord): Promise<void>
  resolveHarnessEnv(target: EnvTarget, envCtx: Context): Promise<ExecutionEnv>
  readRemoteFileForReview(
    conversationId: number,
    remotePath: string,
    ctx: Context
  ): Promise<RemoteReviewReadResult | null>
  canonicalizeRemotePath(
    conversationId: number,
    remotePath: string,
    ctx: Context
  ): Promise<string | null>
  resolveExecutionEnvForConversation(
    conversationId: number,
    cwd: string,
    options?: { readonly readOnlyWorkspace?: boolean; readonly rootConversationId?: number }
  ): Promise<ExecutionEnv>
  syncOrchestratorReadOnly(conversationId: number, readOnly: boolean): void
  evictGondolinConversation(conversationId: number): Promise<void>
  evictTarget(targetId: string): void
  close(): Promise<void>
}

export function workspaceEnvStateFromKey(workspaceKey: string): WorkspaceEnvState {
  const loc = parseWorkspaceLocation(workspaceKey)
  if (loc.kind === 'remote') {
    return {
      kind: 'remote',
      targetId: loc.targetId,
      remoteCwd: loc.remoteCwd,
      workspaceKey: loc.key,
    }
  }
  return { kind: 'local' }
}

export function effectiveAgentCwd(workspaceKey: string): string {
  const loc = parseWorkspaceLocation(workspaceKey)
  return loc.kind === 'remote' ? loc.remoteCwd : loc.path
}

export function createMultiHarnessEnvController(
  options: MultiExecutionEnvOptions & {
    getHarness?: () => Harness | null
    resolveOwnerRootId?: (conversationId: number, ctx: Context) => Promise<number | undefined>
    isStrictHomeReadsEnabled?: () => boolean
    resolveConversationReadOnlyDirs?: (
      conversationId: number,
      rootConversationId?: number
    ) => readonly string[]
  }
): MultiHarnessEnvController {
  const manager = createMultiExecutionEnvManager(options)
  const envStates = new Map<number, WorkspaceEnvState>()
  const orchWatchStops = new Map<number, () => Promise<void>>()

  const ensureOrchWatch = (poolKey: number): void => {
    if (orchWatchStops.has(poolKey) || !options.gondolinPool) return
    const harness = options.getHarness?.()
    if (!harness) return
    const pool = options.gondolinPool
    orchWatchStops.set(
      poolKey,
      attachGondolinOrchestratorWatch(harness, poolKey, (ro) =>
        pool.setReadOnlyResolver(poolKey, () => ro)
      )
    )
  }

  const resolveForMode = (
    state: Exclude<WorkspaceEnvState, { kind: 'remote' }>,
    id: number,
    cwd: string,
    readOnlyWorkspace: boolean,
    rootId?: number
  ): ExecutionEnv => {
    const local = manager.envForLocal(cwd)
    switch (state.kind) {
      case 'gondolin': {
        const pool = options.gondolinPool
        if (!pool) throw new Error('Gondolin micro-VM pool is not configured for this daemon')
        const poolKey = rootId ?? id
        const isReadOnly = () => readOnlyWorkspace
        pool.setReadOnlyResolver(poolKey, isReadOnly)
        ensureOrchWatch(poolKey)
        return createGondolinExecutionEnv(local, {
          conversationId: id,
          workspacePath: cwd,
          isReadOnlyWorkspace: isReadOnly,
          getVm: () => pool.acquire(poolKey, cwd, isReadOnly),
        })
      }
      case 'local':
        return options.sandbox === 'off'
          ? local
          : createSandboxedExecutionEnv(local, {
              workspacePath: cwd,
              readOnlyWorkspace,
              extraReadOnlyDirs: options.resolveConversationReadOnlyDirs?.(id, rootId),
              egressProxy: options.egressProxy,
              strictHomeReads: options.isStrictHomeReadsEnabled?.() === true,
            })
      default: {
        const exhaustive: never = state
        return exhaustive
      }
    }
  }

  return {
    manager,
    isRemote: (conversationId) => envStates.get(conversationId)?.kind === 'remote',
    isGondolin: (conversationId) => envStates.get(conversationId)?.kind === 'gondolin',
    stateOf: (conversationId) => envStates.get(conversationId),

    async ensureState(conversationId, read, ctx) {
      const cached = envStates.get(conversationId)
      if (cached) return cached
      const doc = await read.snapshot(WorkspaceEnvDoc, conversationIdOf(conversationId), ctx)
      const state: WorkspaceEnvState = doc?.env ?? { kind: 'local' }
      envStates.set(conversationId, state)
      return state
    },

    hydrateFromWorkspaceKey(conversationId, workspaceKey) {
      const existing = envStates.get(conversationId)
      if (existing) return existing
      const state = workspaceEnvStateFromKey(workspaceKey)
      // Only cache remote keys eagerly; local paths may be persisted `{ kind: 'gondolin' }` in WorkspaceEnvDoc.
      if (state.kind === 'remote') envStates.set(conversationId, state)
      return state
    },

    async persistWorkspaceEnv(harness, conversationId, workspaceKey, ctx, executionBackend) {
      const base = workspaceEnvStateFromKey(workspaceKey)
      const preserveGondolin =
        executionBackend === undefined &&
        base.kind === 'local' &&
        envStates.get(conversationId)?.kind === 'gondolin'
      const state: WorkspaceEnvState =
        base.kind === 'local' && (executionBackend === 'gondolin' || preserveGondolin)
          ? { kind: 'gondolin' }
          : base
      envStates.set(conversationId, state)
      if (state.kind === 'local') return
      await harness.commit(async (tx) => {
        const draft = await tx.doc(WorkspaceEnvDoc, conversationIdOf(conversationId))
        draft.env = state
      }, ctx)
    },

    async inheritOnCreate(tx, conversation) {
      const parentId = conversation.owner?.conversationId ?? conversation.parent?.conversationId
      if (parentId === undefined) return
      let parentState = envStates.get(Number(parentId))
      if (!parentState) {
        if (conversation.parent?.conversationId === parentId) {
          parentState = (await tx.doc(WorkspaceEnvDoc, conversation.id)).env
        } else {
          parentState = (await tx.doc(WorkspaceEnvDoc, parentId)).env
        }
        envStates.set(Number(parentId), parentState)
      }
      envStates.set(Number(conversation.id), parentState)
      // Forks inherit WorkspaceEnvDoc via `fork: 'current'`; task-owned subagents need explicit copy.
      if (
        conversation.owner?.conversationId !== undefined &&
        (parentState.kind === 'remote' || parentState.kind === 'gondolin')
      ) {
        const draft = await tx.doc(WorkspaceEnvDoc, conversation.id)
        draft.env = parentState
      }
    },

    async resolveHarnessEnv(target, envCtx) {
      const id = Number(target.conversationId)
      let state = envStates.get(id)
      if (!state) {
        const doc = await target.read.snapshot(WorkspaceEnvDoc, target.conversationId, envCtx)
        state = doc?.env ?? { kind: 'local' }
        envStates.set(id, state)
      }
      if (state.kind === 'remote') {
        return manager.envForRemote(state.targetId, target.cwd || state.remoteCwd)
      }
      if (state.kind === 'local' && options.sandbox === 'off')
        return manager.envForLocal(target.cwd)
      const policySnap = await target.read.snapshot(
        ConversationPolicyDoc,
        target.conversationId,
        envCtx
      )
      const rootId =
        policySnap?.rootConversationId ??
        (options.resolveOwnerRootId ? await options.resolveOwnerRootId(id, envCtx) : undefined)
      const orchConvId = rootId !== undefined ? conversationIdOf(rootId) : target.conversationId
      const orchSnap = await target.read.snapshot(OrchestratorDoc, orchConvId, envCtx)
      const readOnly = isSplitOrchestrator(orchSnap) && orchSnap.phase === 'plan'
      return resolveForMode(state, id, target.cwd ?? options.defaultCwd, readOnly, rootId)
    },

    async readRemoteFileForReview(conversationId, remotePath, ctx) {
      const state = envStates.get(conversationId)
      if (!state || state.kind !== 'remote') return null
      const remoteEnv = await manager.envForRemote(state.targetId, state.remoteCwd)
      const info = await remoteEnv.fileInfo(remotePath, ctx)
      if (!info.ok)
        return info.error.code === 'not_found'
          ? { exists: false }
          : { exists: true, unpreviewable: true }
      if (info.value.size > MAX_REVIEW_REMOTE_BYTES) return { exists: true, unpreviewable: true }
      const read = await remoteEnv.readTextFile(remotePath, ctx)
      if (!read.ok || read.value.includes('\0')) return { exists: true, unpreviewable: true }
      return { exists: true, content: read.value }
    },

    async canonicalizeRemotePath(conversationId, remotePath, ctx) {
      const state = envStates.get(conversationId)
      if (!state || state.kind !== 'remote') return null
      const remoteEnv = await manager.envForRemote(state.targetId, state.remoteCwd)
      return canonicalizeRemoteEnvPath(remoteEnv, state.remoteCwd, remotePath, ctx)
    },

    async resolveExecutionEnvForConversation(conversationId, cwd, resolveOptions) {
      const state = envStates.get(conversationId) ?? workspaceEnvStateFromKey(cwd)
      if (state.kind === 'remote') return manager.envForRemote(state.targetId, state.remoteCwd)
      return resolveForMode(
        state,
        conversationId,
        cwd,
        resolveOptions?.readOnlyWorkspace === true,
        resolveOptions?.rootConversationId
      )
    },

    syncOrchestratorReadOnly: (id, ro) => options.gondolinPool?.setReadOnlyResolver(id, () => ro),
    async evictGondolinConversation(id) {
      const stop = orchWatchStops.get(id)
      orchWatchStops.delete(id)
      await Promise.allSettled([stop?.(), options.gondolinPool?.evictConversation(id)])
    },
    evictTarget: (targetId) => manager.evictTarget(targetId),
    async close() {
      envStates.clear()
      const stops = [...orchWatchStops.values()]
      orchWatchStops.clear()
      await Promise.allSettled([
        ...stops.map((s) => s()),
        options.gondolinPool?.closeAll(),
        manager.close(),
      ])
    },
  }
}
