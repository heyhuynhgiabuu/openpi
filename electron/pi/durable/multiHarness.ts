import type { Context } from '@earendil-works/chord/context'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { Harness, type Conversation } from '@earendil-works/pi-durable'
import { CodingTools } from '@earendil-works/pi-durable/tools'
import { slashCommandsOf } from './commands'
import { attachDurableEvents, watchConversationSettled } from './events'
import { conversationIdOf } from './ids'
import { importSessionInto } from './importer'
import {
  bashInConversation,
  compactConversation,
  configureConversation,
  forkTrackedConversation,
  navigateTrackedConversation,
  openTrackedConversation,
  promptConversation,
  queueConversation,
  setConversationName,
  statsForConversation,
  type TrackedConversation,
} from './multiHarnessOps'
import {
  buildAgentConfig,
  createMcpIsolationReconciler,
  registerTrackedEntry,
  toManagedConversationState,
} from './multiHarnessMcp'
import {
  exportTrackedConversation,
  readConversationTrajectoryOnly,
  trajectoryForTrackedConversation,
  treeForTrackedConversation,
} from './multiHarnessReadOps'
import { stopBackgroundSubagent } from './subagentControl'
import { resolveSubagentOwnershipInStore } from './subagentOwnership'
import { effectiveAgentCwd } from './multiHarnessEnv'
import { createMultiHarnessEnvironment } from './multiHarnessSetup'
import type {
  CreateConversationInput,
  ImportJsonlConversationInput,
  ImportJsonlConversationResult,
  ManagedConversationState,
  MultiDurableHarness,
  MultiDurableHarnessOptions,
  OpenConversationInput,
} from './multiHarnessTypes'
import {
  attachLiveViewSubscription,
  loadOlderConversationEntries,
  snapshotConversationView,
} from './multiHarnessView'
import { expandInput } from './sections'

const ctx: Context = BACKGROUND_CONTEXT
export async function openMultiDurableHarness(
  options: MultiDurableHarnessOptions
): Promise<MultiDurableHarness> {
  const tracked = new Map<number, TrackedConversation>()
  const childWorkspaces = new Map<number, string>()
  const activeStops = new Set<() => Promise<void>>()
  const workspaceOf = (conversationId: number): string | null =>
    tracked.get(conversationId)?.cwd ?? childWorkspaces.get(conversationId) ?? null
  const env = createMultiHarnessEnvironment(options, workspaceOf, ctx)
  if (options.tools !== false) env.registry.install(CodingTools)
  const codemode = env.installCodemode()
  const closeMcp = await env.installMcp()
  await env.installBrowserTools()

  const harness = await Harness.open(
    options.storage,
    {
      models: options.models,
      registry: env.registry,
      settings: { compaction: options.compaction ?? {} },
      env: (target, envCtx) => env.envController.resolveHarnessEnv(target, envCtx),
      conversationCreated: async (tx, conversation) => {
        const parentId = conversation.owner?.conversationId ?? conversation.parent?.conversationId
        const parentCwd = parentId !== undefined ? workspaceOf(Number(parentId)) : null
        if (parentCwd) childWorkspaces.set(Number(conversation.id), parentCwd)
        await env.envController.inheritOnCreate(tx, conversation)
      },
      onReport: (report) => options.onReport?.(report),
    },
    ctx
  )
  env.bindHarness(harness)
  await env.uiGate.rehydratePendingGates(ctx)

  const requireTracked = (id: number): TrackedConversation => {
    const entry = tracked.get(id)
    if (!entry) throw new Error(`Durable conversation ${id} is not open`)
    return entry
  }
  const registerConversation = (
    conversation: Conversation,
    cwd: string,
    branches?: Conversation[]
  ) =>
    registerTrackedEntry(
      tracked,
      (id, ws) => env.envController.hydrateFromWorkspaceKey(id, ws),
      conversation,
      cwd,
      branches
    )
  const toState = (entry: TrackedConversation): Promise<ManagedConversationState> =>
    toManagedConversationState(entry, ctx)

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
  const mcpIso = createMcpIsolationReconciler({
    registry: env.registry,
    foreignMcpExtensionsFor: (cwd) => env.foreignMcpExtensionsFor(cwd),
    childWorkspaces,
    getConversation: (id) => harness.conversation(conversationIdOf(id), ctx),
    ctx,
  })

  return {
    async createConversation(input: CreateConversationInput): Promise<ManagedConversationState> {
      await env.syncWorkspaceTrust(input.cwd)
      const foreign = mcpIso.foreignExtensions(input.cwd)
      const agent = buildAgentConfig(input, effectiveAgentCwd(input.cwd), foreign)
      const conversation = await harness.createConversation(
        { ownership: { kind: 'ownerless' }, agent },
        ctx
      )
      await env.envController.persistWorkspaceEnv(harness, Number(conversation.id), input.cwd, ctx)
      mcpIso.record(Number(conversation.id), foreign)
      const entry = registerConversation(conversation, input.cwd)
      await mcpIso.reconcile(tracked.values())
      return toState(entry)
    },

    openConversation: async (input: OpenConversationInput): Promise<ManagedConversationState> => {
      await env.syncWorkspaceTrust(input.cwd)
      return toState(
        await openTrackedConversation(harness, tracked, input, registerConversation, ctx, () =>
          mcpIso.reconcile(tracked.values())
        )
      )
    },
    async importJsonlConversation(
      input: ImportJsonlConversationInput
    ): Promise<ImportJsonlConversationResult> {
      await env.syncWorkspaceTrust(input.cwd)
      const foreign = mcpIso.foreignExtensions(input.cwd)
      const agent = buildAgentConfig({ model: input.model }, effectiveAgentCwd(input.cwd), foreign)
      const conv = await harness.createConversation(
        { ownership: { kind: 'ownerless' }, agent },
        ctx
      )
      const importResult = await importSessionInto(conv, input.filePath, ctx)
      mcpIso.record(Number(conv.id), foreign)
      registerConversation(conv, input.cwd)
      await mcpIso.reconcile(tracked.values())
      return { conversationId: Number(conv.id), importResult }
    },
    hasConversation: (id) => tracked.has(id),
    listOpenConversationIds: () => [...tracked.keys()],
    prompt: (id, content, requestId) =>
      promptConversation(requireTracked(id), content, ctx, requestId),
    queue: (id, content, mode, displayText, requestId) =>
      queueConversation(requireTracked(id), content, mode, ctx, displayText, requestId),
    getImageProcessor: () => env.getImageProcessor(),
    async abort(conversationId: number): Promise<void> {
      const entry = requireTracked(conversationId)
      entry.abortGeneration += 1
      await entry.conversation.abort(ctx)
      await env.uiGate.prunePendingGates(ctx).catch(() => undefined)
    },
    configure: (id, change) => configureConversation(requireTracked(id), change, ctx),
    compact: (id, instructions) =>
      compactConversation(harness, requireTracked(id), instructions, ctx),
    async executeBash(id, command, bash) {
      const entry = requireTracked(id)
      const runner = await env.bashRunnerFor(id, entry.cwd)
      return bashInConversation(runner, entry, command, bash?.excludeFromContext, ctx)
    },
    setSessionName: (id, name) => setConversationName(requireTracked(id), name, ctx),
    async agentState(id: number) {
      const agent = await requireTracked(id).conversation.agent(ctx)
      return agent.model
        ? { model: agent.model, thinkingLevel: agent.thinkingLevel }
        : { thinkingLevel: agent.thinkingLevel }
    },
    stats: (id) => statsForConversation(harness, requireTracked(id), ctx),
    fork: (id, lineId, header) =>
      forkTrackedConversation(requireTracked(id), lineId, header, registerConversation, ctx),
    navigate: (id, lineId, header) =>
      navigateTrackedConversation(
        harness,
        requireTracked(id),
        lineId,
        header,
        registerConversation,
        ctx,
        (branchId, cwd) => env.envController.persistWorkspaceEnv(harness, branchId, cwd, ctx)
      ),
    exportSession: (id, targetPath, header) =>
      exportTrackedConversation(requireTracked(id), targetPath, header, ctx),
    getSessionTree: (id, sessionPath, header, leafId) =>
      treeForTrackedConversation(requireTracked(id), sessionPath, header, leafId, ctx),
    getSessionTrajectory: (id, sessionPath, header, leafId) =>
      trajectoryForTrackedConversation(requireTracked(id), sessionPath, header, leafId, ctx),
    renderInput: async (id, text) =>
      options.userAgentDir
        ? expandInput(text, await env.resolveCustomizations(requireTracked(id).cwd))
        : text,
    promptCommands: async (cwd) =>
      options.userAgentDir ? slashCommandsOf(await env.resolveCustomizations(cwd)) : [],
    diagnostics: () => env.diagnostics,
    getConversationSnapshot: (id, meta, limit) => {
      const entry = requireTracked(id)
      return snapshotConversationView(
        harness,
        entry.conversation,
        meta,
        entry.queued.textFor,
        ctx,
        limit
      )
    },
    loadOlderEntries: (id, beforeEntryId, limit) =>
      loadOlderConversationEntries(requireTracked(id).conversation, beforeEntryId, ctx, limit),
    async subscribeView(conversationId, getMeta, listener, subOptions) {
      const entry = requireTracked(conversationId)
      const sub = await attachLiveViewSubscription({
        harness,
        conversation: entry.conversation,
        getMeta,
        queuedTextFor: entry.queued.textFor,
        listener,
        onWarn: warnWatch,
        ctx,
        flushMs: subOptions?.flushMs,
      })
      return trackStop(() => sub.unsubscribe())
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
    resolveSubagentOwnership: (id) => resolveSubagentOwnershipInStore(options.storage, id, ctx),
    stopSubagent: (parentId, selector) => stopBackgroundSubagent(harness, parentId, selector, ctx),
    resolveUiGate: (response) => env.uiGate.resolveGate(response, ctx),
    listPendingUiGates: () => env.uiGate.listPendingGates(ctx),
    rehydratePendingUiGates: () => env.uiGate.rehydratePendingGates(ctx),
    replayPendingUiGates: () => env.uiGate.replayPendingGates(ctx),
    readSessionTrajectory: (id, sessionPath, header, branchIds, leafId) =>
      readConversationTrajectoryOnly(harness, id, sessionPath, header, branchIds, leafId, ctx),
    searchWorkspaceFiles: (cwd, query, pageSize) => env.searchWorkspaceFiles(cwd, query, pageSize),
    syncWorkspaceTrust: async (workspacePath) => {
      await env.syncWorkspaceTrust(workspacePath)
      await mcpIso.reconcile(tracked.values())
    },
    waitIdle: () => harness.waitForIdle(ctx),
    async close(): Promise<void> {
      env.cancelAllBash()
      await Promise.all([...activeStops].map((stop) => stop().catch(() => undefined)))
      activeStops.clear()
      try {
        await harness.close(ctx)
      } finally {
        await Promise.allSettled([
          env.closeFileSearches(),
          closeMcp?.(),
          codemode.close(),
          env.envController.close(),
        ])
        tracked.clear()
        childWorkspaces.clear()
        mcpIso.clear()
        env.clearCaches()
      }
    },
  }
}
