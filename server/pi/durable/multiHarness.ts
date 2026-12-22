import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context'
import { Harness, type Conversation } from '@earendil-works/pi-durable'
import { slashCommandsOf } from './commands'
import { attachDurableEvents, watchConversationSettled } from './events'
import { conversationIdOf } from './ids'
import { importSessionInto } from './importer'
import { initLifecycleAbort } from './lifecycleAbort'
import * as ops from './multiHarnessOps'
import * as mcp from './multiHarnessMcp'
import * as readOps from './multiHarnessReadOps'
import { createSubagentRuntimeActions } from './subagentMessage'
import { effectiveAgentCwd } from './multiHarnessEnv'
import { onForkOrchestratorReset } from './orchestratorDoc'
import * as orchOps from './orchestratorHarnessOps'
import { inheritConversationPolicyOnCreate } from './policyDoc'
import { createMultiHarnessEnvironment } from './multiHarnessSetup'
import { releaseMultiHarnessDeps, releaseMultiHarnessOnFailure } from './release'
import type * as types from './multiHarnessTypes'
import * as viewOps from './multiHarnessView'
import { expandInput } from './sections'

const ctx: Context = BACKGROUND_CONTEXT
export async function openMultiDurableHarness(
  options: types.MultiDurableHarnessOptions
): Promise<types.MultiDurableHarness> {
  const tracked = new Map<number, ops.TrackedConversation>()
  const childWorkspaces = new Map<number, string>()
  const activeStops = new Set<() => Promise<void>>()
  const orchRefreshers = new Map<number, Set<() => void>>()
  const notifyOrchWatch = (id: number): void => {
    for (const fn of orchRefreshers.get(id) ?? []) fn()
  }
  const workspaceOf = (conversationId: number): string | null =>
    tracked.get(conversationId)?.cwd ?? childWorkspaces.get(conversationId) ?? null
  const env = createMultiHarnessEnvironment(options, workspaceOf, ctx)
  const { codemode, harness, abort } = await (async () => {
    let cm: { close(): Promise<void> } | undefined
    let h: Harness | undefined
    try {
      await env.installCodingTools()
      cm = env.installCodemode()
      await env.installMcp()
      await env.installDesktopTools()
      h = await Harness.open(
        options.storage,
        {
          models: options.models,
          registry: env.registry,
          settings: { compaction: options.compaction ?? {} },
          env: (target, envCtx) => env.envController.resolveHarnessEnv(target, envCtx),
          conversationCreated: async (tx, conversation) => {
            const ownerId = conversation.owner?.conversationId
            const parentCwd = ownerId !== undefined ? workspaceOf(Number(ownerId)) : null
            if (parentCwd) childWorkspaces.set(Number(conversation.id), parentCwd)
            await env.envController.inheritOnCreate(tx, conversation)
            await onForkOrchestratorReset(tx, conversation)
            await inheritConversationPolicyOnCreate(tx, conversation)
          },
          onReport: (report) => options.onReport?.(report),
        },
        ctx
      )
      env.bindHarness(h)
      return {
        codemode: cm,
        harness: h,
        abort: await initLifecycleAbort(h, options, tracked, env, ctx),
      }
    } catch (error) {
      tracked.clear()
      childWorkspaces.clear()
      return releaseMultiHarnessOnFailure(env, error, ctx, h, cm?.close)
    }
  })()

  const requireTracked = (id: number): ops.TrackedConversation => {
    const entry = tracked.get(id)
    if (!entry) throw new Error(`Durable conversation ${id} is not open`)
    return entry
  }
  const hydrate = (id: number, ws: string) => env.envController.hydrateFromWorkspaceKey(id, ws)
  const registerConversation = (conv: Conversation, cwd: string, branches?: Conversation[]) =>
    mcp.registerTrackedEntry(tracked, hydrate, conv, cwd, branches)
  const toState = (entry: ops.TrackedConversation): Promise<types.ManagedConversationState> =>
    mcp.toManagedConversationState(entry, ctx)

  const trackStop = (fn: () => Promise<void>): (() => Promise<void>) => {
    const stop = async (): Promise<void> => {
      activeStops.delete(stop)
      await fn()
    }
    activeStops.add(stop)
    return stop
  }
  const warnWatch = (err: unknown): void => {
    env.diagnostics.push({ type: 'warning', message: `Durable watch failed: ${String(err)}` })
  }
  const mcpIso = mcp.createMcpIsolationReconciler({
    registry: env.registry,
    foreignMcpExtensionsFor: (cwd) => env.foreignMcpExtensionsFor(cwd),
    childWorkspaces,
    getConversation: (id) => harness.conversation(conversationIdOf(id), ctx),
    ctx,
  })

  const spawnOwnerless = async (
    cwd: string,
    cfg: Pick<types.CreateConversationInput, 'model' | 'thinkingLevel'>
  ) => {
    await env.syncWorkspaceTrust(cwd)
    const foreign = mcpIso.foreignExtensions(cwd)
    const agent = mcp.buildAgentConfig(cfg, effectiveAgentCwd(cwd), foreign)
    const conversation = await harness.createConversation(
      { ownership: { kind: 'ownerless' }, agent },
      ctx
    )
    return { conversation, foreign }
  }

  return {
    async createConversation(input: types.CreateConversationInput) {
      const { conversation, foreign } = await spawnOwnerless(input.cwd, input)
      await env.envController.persistWorkspaceEnv(harness, Number(conversation.id), input.cwd, ctx)
      mcpIso.record(Number(conversation.id), foreign)
      const entry = registerConversation(conversation, input.cwd)
      await mcpIso.reconcile(tracked.values())
      return toState(entry)
    },
    openConversation: async (input: types.OpenConversationInput) => {
      await env.syncWorkspaceTrust(input.cwd)
      return toState(
        await ops.openTrackedConversation(harness, tracked, input, registerConversation, ctx, () =>
          mcpIso.reconcile(tracked.values())
        )
      )
    },
    async importJsonlConversation(input: types.ImportJsonlConversationInput) {
      const { conversation: conv, foreign } = await spawnOwnerless(input.cwd, {
        model: input.model,
      })
      const importResult = await importSessionInto(conv, input.filePath, ctx)
      mcpIso.record(Number(conv.id), foreign)
      registerConversation(conv, input.cwd)
      await mcpIso.reconcile(tracked.values())
      return { conversationId: Number(conv.id), importResult }
    },
    hasConversation: (id) => tracked.has(id),
    listOpenConversationIds: () => [...tracked.keys()],
    prompt: async (id, content, requestId) => {
      await env.permissions.clearTurnSkipPreApply(id)
      await orchOps.resetOrchestratorIfIdleBeforeSubmit(harness, id, ctx)
      return ops.promptConversation(requireTracked(id), content, ctx, requestId)
    },
    submitPrompt: async (id, content, requestId) => {
      await env.permissions.clearTurnSkipPreApply(id)
      await orchOps.resetOrchestratorIfIdleBeforeSubmit(harness, id, ctx)
      return ops.submitPromptConversation(requireTracked(id), content, ctx, requestId)
    },
    queue: async (id, content, mode, displayText, requestId) => {
      await env.permissions.clearTurnSkipPreApply(id)
      await orchOps.resetOrchestratorIfIdleBeforeSubmit(harness, id, ctx)
      return ops.queueConversation(requireTracked(id), content, mode, ctx, displayText, requestId)
    },
    abortSubmission: (id, submissionId) =>
      ops.abortQueuedSubmission(harness, tracked.get(id), submissionId, ctx),
    getImageProcessor: () => env.getImageProcessor(),
    abort,
    configure: (id, change) => ops.configureConversation(requireTracked(id), change, ctx),
    ...orchOps.createOrchestratorHarnessActions(harness, options.models, ctx, notifyOrchWatch),
    compact: (id, instructions) =>
      ops.compactConversation(harness, requireTracked(id), instructions, ctx),
    async executeBash(id, command, bash) {
      const entry = requireTracked(id)
      const runner = await env.bashRunnerFor(id, entry.cwd)
      return ops.bashInConversation(runner, entry, command, bash?.excludeFromContext, ctx)
    },
    setSessionName: (id, name) => ops.setConversationName(requireTracked(id), name, ctx),
    async agentState(id: number) {
      const agent = await requireTracked(id).conversation.agent(ctx)
      return agent.model
        ? { model: agent.model, thinkingLevel: agent.thinkingLevel }
        : { thinkingLevel: agent.thinkingLevel }
    },
    stats: (id) => ops.statsForConversation(harness, options.storage, requireTracked(id), ctx),
    fork: (id, lineId, header) =>
      ops.forkTrackedConversation(requireTracked(id), lineId, header, registerConversation, ctx),
    navigate: (id, lineId, header) =>
      ops.navigateTrackedConversation(
        harness,
        requireTracked(id),
        lineId,
        header,
        registerConversation,
        ctx,
        (b, cwd) => env.envController.persistWorkspaceEnv(harness, b, cwd, ctx)
      ),
    ...readOps.createReadAndExportActions(harness, requireTracked, ctx),
    renderInput: async (id, text) =>
      options.userAgentDir
        ? expandInput(text, await env.resolveCustomizations(requireTracked(id).cwd))
        : text,
    promptCommands: async (cwd) =>
      options.userAgentDir ? slashCommandsOf(await env.resolveCustomizations(cwd)) : [],
    diagnostics: () => env.diagnostics,
    getConversationSnapshot: (id, meta, limit) => {
      const e = requireTracked(id)
      return viewOps.snapshotConversationView(
        harness,
        e.conversation,
        meta,
        e.queued.textFor,
        ctx,
        limit,
        e.queued.draftFor,
        options.models
      )
    },
    async subscribeView(conversationId, getMeta, listener, subOptions) {
      const entry = requireTracked(conversationId)
      const sub = await viewOps.attachLiveViewSubscription({
        harness,
        conversation: entry.conversation,
        getMeta,
        queuedTextFor: entry.queued.textFor,
        queuedDraftFor: entry.queued.draftFor,
        listener,
        onWarn: warnWatch,
        ctx,
        flushMs: subOptions?.flushMs,
        models: options.models,
      })
      const set = orchRefreshers.get(conversationId) ?? new Set<() => void>()
      set.add(sub.refreshOrchestrator)
      orchRefreshers.set(conversationId, set)
      return trackStop(async () => {
        set.delete(sub.refreshOrchestrator)
        if (set.size === 0) orchRefreshers.delete(conversationId)
        await sub.unsubscribe()
      })
    },
    async subscribeEvents(conversationId, onEvent) {
      const entry = requireTracked(conversationId)
      let seenAbort = entry.abortGeneration
      const handle = await attachDurableEvents(entry.conversation, ctx, onEvent, {
        queuedText: entry.queued.textFor,
        consumeAborted: () =>
          entry.abortGeneration === seenAbort ? false : ((seenAbort = entry.abortGeneration), true),
      })
      return trackStop(() => handle.stop())
    },
    watchRunSettled: (id, cb) => watchConversationSettled(harness, ctx, activeStops, id, cb),
    clearCaches: () => env.clearCaches(),
    getRemoteExecutionEnv: (id, cwd) => env.envController.manager.envForRemote(id, cwd),
    openRemoteTerminal: (id, opts) => env.envController.manager.openRemoteTerminal(id, opts),
    evictRemoteTarget: (targetId) => env.evictRemoteTarget(targetId),
    ...createSubagentRuntimeActions({
      harness,
      storage: options.storage,
      workspaceOf,
      childWorkspaces,
      clearTurnSkipPreApply: (id) => env.permissions.clearTurnSkipPreApply(id),
      ctx,
    }),
    resolveUiGate: (response) => env.uiGate.resolveGate(response, ctx),
    listPendingUiGates: () => env.uiGate.listPendingGates(ctx),
    rehydratePendingUiGates: () => env.uiGate.rehydratePendingGates(ctx),
    replayPendingUiGates: () => env.uiGate.replayPendingGates(ctx),
    searchWorkspaceFiles: (cwd, query, pageSize) => env.searchWorkspaceFiles(cwd, query, pageSize),
    syncWorkspaceTrust: async (workspacePath) => {
      await env.syncWorkspaceTrust(workspacePath)
      await mcpIso.reconcile(tracked.values())
    },
    reloadMcp: async (reloadOptions) => {
      await env.reloadMcp(reloadOptions)
      await mcpIso.reconcile(tracked.values())
    },
    reloadWebTools: () => env.reloadWebTools(),
    getConversationPermission: (id) =>
      env.permissions.getConversationPermission(id, env.envController.isRemote(id)),
    setConversationPermissionMode: (id, mode) =>
      env.permissions.setConversationPermissionMode(id, mode, env.envController.isRemote(id)),
    clearTurnSkipPreApply: (id) => env.permissions.clearTurnSkipPreApply(id),
    waitIdle: () => harness.waitForIdle(ctx),
    async close(): Promise<void> {
      env.cancelAllBash()
      await Promise.all([...activeStops].map((stop) => stop().catch(() => undefined)))
      activeStops.clear()
      try {
        await harness.close(ctx)
      } finally {
        await releaseMultiHarnessDeps(env, codemode.close)
        tracked.clear()
        childWorkspaces.clear()
        mcpIso.clear()
      }
    },
  }
}
