import type { Context } from '@earendil-works/chord/context'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { Harness, type Conversation } from '@earendil-works/pi-durable'
import { CodingTools } from '@earendil-works/pi-durable/tools'
import { mergeConversationBranches } from './branches'
import { slashCommandsOf } from './commands'
import { attachDurableEvents, watchConversationSettled } from './events'
import { importSessionInto } from './importer'
import {
  bashInConversation,
  compactConversation,
  configureConversation,
  exportTrackedConversation,
  forkTrackedConversation,
  navigateTrackedConversation,
  openTrackedConversation,
  promptConversation,
  queueConversation,
  setConversationName,
  statsForConversation,
  trajectoryForTrackedConversation,
  treeForTrackedConversation,
  type TrackedConversation,
} from './multiHarnessOps'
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
import { createQueuedTexts } from './queued'
import { expandInput } from './sections'

/**
 * Single multi-conversation Durable Harness hosted in Electron Main (Stage 3.3).
 *
 * Hosts concurrent conversations across multiple workspaces on one shared `Storage` (`openpi.sqlite`
 * `pi_*` tables) without aborting background conversations when the UI switches active threads.
 * Pure TypeScript + pi-durable only (zero Electron or legacy SDK imports).
 */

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

  const harness = await Harness.open(
    options.storage,
    {
      models: options.models,
      registry: env.registry,
      settings: { compaction: options.compaction ?? {} },
      env: (target, envCtx) => env.envController.resolveHarnessEnv(target, envCtx),
      conversationCreated: async (tx, conversation) => {
        const parentId = conversation.owner?.conversationId ?? conversation.parent?.conversationId
        if (parentId !== undefined) {
          const parentCwd = workspaceOf(Number(parentId))
          if (parentCwd) childWorkspaces.set(Number(conversation.id), parentCwd)
        }
        await env.envController.inheritOnCreate(tx, conversation)
      },
      onReport: (report) => options.onReport?.(report),
    },
    ctx
  )

  if (options.tools !== false) env.registry.install(CodingTools)
  const codemode = env.installCodemode()
  const closeMcp = await env.installMcp()
  await env.installBrowserTools()

  function requireTracked(conversationId: number): TrackedConversation {
    const entry = tracked.get(conversationId)
    if (!entry) throw new Error(`Durable conversation ${conversationId} is not open`)
    return entry
  }

  function registerConversation(
    conversation: Conversation,
    cwd: string,
    branches?: Conversation[]
  ): TrackedConversation {
    const id = Number(conversation.id)
    env.envController.hydrateFromWorkspaceKey(id, cwd)
    const existing = tracked.get(id)
    if (existing) {
      existing.cwd = cwd
      if (branches && branches.length > 0) {
        existing.branches = mergeConversationBranches(
          existing.branches,
          branches,
          existing.conversation
        )
      }
      return existing
    }
    const entry: TrackedConversation = {
      conversation,
      cwd,
      branches: branches ?? [conversation],
      queued: createQueuedTexts(),
      abortGeneration: 0,
    }
    tracked.set(id, entry)
    return entry
  }

  async function toState(entry: TrackedConversation): Promise<ManagedConversationState> {
    const agent = await entry.conversation.agent(ctx)
    const state: ManagedConversationState = {
      conversationId: Number(entry.conversation.id),
      cwd: entry.cwd,
      thinkingLevel: agent.thinkingLevel,
    }
    if (agent.model) state.model = agent.model
    return state
  }

  const warnWatch = (err: unknown): void => {
    env.diagnostics.push({ type: 'warning', message: `Durable watch failed: ${String(err)}` })
  }

  return {
    async createConversation(input: CreateConversationInput): Promise<ManagedConversationState> {
      const agentCwd = effectiveAgentCwd(input.cwd)
      const agent =
        input.thinkingLevel !== undefined
          ? { model: input.model, cwd: agentCwd, thinkingLevel: input.thinkingLevel }
          : { model: input.model, cwd: agentCwd }
      const conversation = await harness.createConversation(
        { ownership: { kind: 'ownerless' }, agent },
        ctx
      )
      await env.envController.persistWorkspaceEnv(harness, Number(conversation.id), input.cwd, ctx)
      return toState(registerConversation(conversation, input.cwd))
    },

    openConversation: async (input: OpenConversationInput): Promise<ManagedConversationState> =>
      toState(await openTrackedConversation(harness, tracked, input, registerConversation, ctx)),

    async importJsonlConversation(
      input: ImportJsonlConversationInput
    ): Promise<ImportJsonlConversationResult> {
      const conversation = await harness.createConversation(
        { ownership: { kind: 'ownerless' }, agent: { model: input.model, cwd: input.cwd } },
        ctx
      )
      const importResult = await importSessionInto(conversation, input.filePath, ctx)
      registerConversation(conversation, input.cwd)
      return { conversationId: Number(conversation.id), importResult }
    },

    hasConversation: (id) => tracked.has(id),
    listOpenConversationIds: () => [...tracked.keys()],
    prompt: (id, text) => promptConversation(requireTracked(id), text, ctx),
    queue: (id, text, mode) => queueConversation(requireTracked(id), text, mode, ctx),
    async abort(conversationId: number): Promise<void> {
      const entry = requireTracked(conversationId)
      entry.abortGeneration += 1
      await entry.conversation.abort(ctx)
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
    async agentState(conversationId: number) {
      const agent = await requireTracked(conversationId).conversation.agent(ctx)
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
      const stop = async (): Promise<void> => {
        activeStops.delete(stop)
        await sub.unsubscribe()
      }
      activeStops.add(stop)
      return stop
    },
    async subscribeEvents(conversationId, onEvent) {
      const entry = requireTracked(conversationId)
      // Per-subscription cursor: every subscriber sees a given abort once,
      // rather than competing for a shared consumed flag.
      let seenAbortGeneration = entry.abortGeneration
      const handle = await attachDurableEvents(entry.conversation, ctx, onEvent, {
        queuedText: entry.queued.textFor,
        consumeAborted: () => {
          if (entry.abortGeneration === seenAbortGeneration) return false
          seenAbortGeneration = entry.abortGeneration
          return true
        },
      })
      const stop = async (): Promise<void> => {
        activeStops.delete(stop)
        await handle.stop()
      }
      activeStops.add(stop)
      return stop
    },
    watchRunSettled: (id, cb) => watchConversationSettled(harness, ctx, activeStops, id, cb),
    clearCaches: () => env.clearCaches(),
    getRemoteExecutionEnv: (id, cwd) => env.envController.manager.envForRemote(id, cwd),
    openRemoteTerminal: (id, opts) => env.envController.manager.openRemoteTerminal(id, opts),
    evictRemoteTarget: (targetId) => env.evictRemoteTarget(targetId),
    resolveSubagentOwnership: (id) => resolveSubagentOwnershipInStore(options.storage, id, ctx),
    stopSubagent: (parentId, selector) => stopBackgroundSubagent(harness, parentId, selector, ctx),
    waitIdle: () => harness.waitForIdle(ctx),
    async close(): Promise<void> {
      env.cancelAllBash()
      await Promise.all([...activeStops].map((stop) => stop().catch(() => undefined)))
      activeStops.clear()
      try {
        await harness.close(ctx)
      } finally {
        await closeMcp?.().catch(() => undefined)
        await codemode.close().catch(() => undefined)
        await env.envController.close().catch(() => undefined)
        tracked.clear()
        childWorkspaces.clear()
        env.clearCaches()
      }
    },
  }
}
