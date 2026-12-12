import type { Context } from '@earendil-works/chord/context'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  createModels,
  type ModelThinkingLevel,
  type Models,
  type MutableModels,
} from '@earendil-works/pi-ai'
import { AssistantEntry, Harness, UserEntry, createRegistry } from '@earendil-works/pi-durable'
import type { SettledSubmissionRecord } from '@earendil-works/pi-durable'
import { expandInput } from './sections'
import { slashCommandsOf } from './commands'
import { computeStats, SESSION_NAME_KIND, type DurableStats } from './stats'
import { createBashRunner, runAndRecord, type BashResult } from './bash'
import { createQueuedTexts } from './queued'
import { answerText, toView } from './view'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { CodingTools } from '@earendil-works/pi-durable/tools'
import { installDurableMcp } from './mcpWiring'
import { createDurableExecutionEnv } from './executionEnv'
import { subscribeConversationView, subscribeTaskGraph } from './watchHelpers'
import { attachDurableEvents } from './events'
import { busyWith } from './activity'
import { runCompaction } from './compaction'
import { activeBranch, forkAtLine, navigate, openBranches, readAll } from './branches'
import { writeSessionTree, type SessionFileHeader, type SessionFileResult } from './sessionFile'
import { openDurableStorage } from './storage'
import { releaseOnFailure } from './release'
import { prepareRegistry } from './registry'
import { installDurableCodemode } from './codemodeWiring'
import type {
  DurableHarness,
  DurableCompaction,
  DurableHarnessOptions,
  DurableNavigation,
  DurableModelRef,
  DurableSubmitResult,
  DurableView,
  DurableQueued,
  TaskGraph,
} from './types'

/**
 * The ONLY module allowed to drive @earendil-works/pi-durable (Phase 8 confinement rule, AGENTS.md).
 * Opens a Harness, runs conversations end-to-end, exposes structural views. Reached from the sidecar
 * by default (`agent.runtime=durable`); `agent.runtime=sdk` remains available as an explicit opt-out.
 */

const ctx: Context = BACKGROUND_CONTEXT

export async function openDurableHarness(options: DurableHarnessOptions): Promise<DurableHarness> {
  const backend = options.backend ?? 'jsonl'
  const storage = await openDurableStorage(
    { backend, directory: options.directory, requireStore: options.requireStore },
    ctx
  )
  const registryModels: MutableModels = createModels()
  options.registerProviders?.(registryModels)
  const models: Models = options.models ?? registryModels
  const registry = createRegistry()
  const prepared = await prepareRegistry(registry, {
    userAgentDir: options.userAgentDir,
    workspacePath: options.workspacePath,
    projectTrusted: options.projectTrusted,
    tools: options.tools,
    subagents: options.subagents,
    policy: options.policy,
    review: options.review,
  })
  const { customizations, diagnostics } = prepared
  const workspace = options.workspacePath ?? process.cwd()
  const executionEnv = createDurableExecutionEnv({
    cwd: workspace,
    remote: options.remote,
    useLocalDaemon: options.useLocalDaemon ?? backend !== 'memory',
    onWarning: (message) => diagnostics.push({ type: 'warning', message }),
  })
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      settings: { compaction: options.compaction ?? {} },
      env: ({ cwd }) => executionEnv.envForCwd(cwd),
      onReport: (report) => options.onReport?.(report),
    },
    ctx
  )
  if (options.tools !== false) registry.install(CodingTools)
  const codemode = installDurableCodemode(registry, {
    enabled: options.codemode ?? options.tools !== false,
    userAgentDir: options.userAgentDir,
    workspacePath: options.workspacePath,
    projectTrusted: options.projectTrusted,
  })

  let closeMcp: (() => Promise<void>) | undefined
  if (options.mcp && options.workspacePath) {
    try {
      const mcp = await installDurableMcp(
        registry,
        {
          agentDir: options.userAgentDir ?? '',
          workspacePath: options.workspacePath,
          projectTrusted: options.projectTrusted === true,
        },
        diagnostics
      )
      closeMcp = mcp.close
    } catch (error) {
      await releaseOnFailure(
        { closeCodemode: codemode.close, closeEnv: executionEnv.close, harness, storage },
        ctx,
        error
      )
    }
  }
  const agent: { model: typeof options.model; cwd?: string } = { model: options.model }
  if (options.workspacePath) agent.cwd = options.workspacePath
  const closeExtras = async (): Promise<void> => {
    await closeMcp?.().catch(() => undefined)
    await codemode.close().catch(() => undefined)
    await executionEnv.close().catch(() => undefined)
  }
  const branches = await openBranches(harness, options.conversationIds, closeExtras, ctx)
  if (branches.length === 0) {
    try {
      branches.push(await harness.root(ctx, { agent }))
    } catch (error) {
      await releaseOnFailure(
        { closeMcp, closeCodemode: codemode.close, closeEnv: executionEnv.close, harness, storage },
        ctx,
        error
      )
    }
  }
  let root = activeBranch(branches)
  const expand = (text: string): string =>
    customizations ? expandInput(text, customizations) : text
  const bashRunner = createBashRunner(executionEnv.envForCwd(workspace), ctx)
  const queued = createQueuedTexts()
  // Bumped on abort(); each event subscription keeps its own cursor so every
  // subscriber reports "Agent stopped" once instead of racing for a shared flag.
  let abortGeneration = 0

  /** The outcome of a settled input submission, with the answer text when the run answered. */
  const resultOf = async (settled: SettledSubmissionRecord): Promise<DurableSubmitResult> => {
    if (settled.status !== 'done' || settled.type !== 'input') {
      const unresolved: DurableSubmitResult = { status: settled.status }
      if ('reason' in settled && settled.reason !== undefined)
        unresolved.reason = String(settled.reason)
      return unresolved
    }
    const view = await root.context(ctx)
    const answer = answerText(view.entries, settled.answer)
    return answer === undefined ? { status: 'done' } : { status: 'done', answerText: answer }
  }

  const warnWatch = (err: unknown): void => {
    diagnostics.push({ type: 'warning', message: `Durable watch failed: ${String(err)}` })
  }

  return {
    async prompt(text: string): Promise<DurableSubmitResult> {
      const submission = await root.submit({ type: 'input', content: text }, ctx)
      return resultOf(await submission.wait(ctx))
    },

    async queue(text: string, mode: 'steer' | 'followUp'): Promise<DurableQueued> {
      queued.expect(text)
      let submission: Awaited<ReturnType<typeof root.submit>>
      try {
        submission = await root.submit({ type: 'input', content: text, whenBusy: mode }, ctx)
      } catch (error) {
        queued.cancel(text)
        throw error
      }
      const id = Number(submission.id)
      queued.bind(id, text)
      const forget = (): void => queued.forget(id)
      const settled = submission.wait(ctx).then(resultOf)
      settled.then(forget, forget)
      return { settled }
    },

    async agentState(): Promise<{ model?: DurableModelRef; thinkingLevel: ModelThinkingLevel }> {
      const agent = await root.agent(ctx)
      return agent.model
        ? { model: agent.model, thinkingLevel: agent.thinkingLevel }
        : { thinkingLevel: agent.thinkingLevel }
    },

    async configure(change: {
      model?: DurableModelRef
      thinkingLevel?: ModelThinkingLevel
    }): Promise<void> {
      await root.configure(change, ctx)
    },

    async setSessionName(name: string): Promise<void> {
      const submission = await root.submit(
        { type: 'write', entry: { kind: SESSION_NAME_KIND, data: { name } } },
        ctx
      )
      await submission.wait(ctx)
    },

    async stats(): Promise<DurableStats> {
      const [ledger, view] = await Promise.all([harness.usage(ctx), root.context(ctx)])
      return computeStats(ledger, view.entries, view.messages.length)
    },

    async abort(): Promise<void> {
      abortGeneration += 1
      await root.abort(ctx)
    },

    renderInput(text: string) {
      return expand(text)
    },

    promptCommands: () => slashCommandsOf(customizations),

    watch: (onView: (view: DurableView) => void) =>
      subscribeConversationView(root, ctx, onView, warnWatch),
    watchTaskGraph: (onGraph: (graph: TaskGraph) => void) =>
      subscribeTaskGraph(harness, ctx, onGraph, warnWatch),

    async snapshot(): Promise<DurableView> {
      const view = await root.context(ctx)
      return toView(root.id, view.entries)
    },

    diagnostics: (): readonly CustomizationDiagnostic[] => diagnostics,

    async watchEvents(
      onEvent: (event: Record<string, unknown>) => void
    ): Promise<() => Promise<void>> {
      const handle = await attachDurableEvents(root, ctx, onEvent, {
        queuedText: queued.textFor,
        consumeAborted: (() => {
          let seen = abortGeneration
          return () => {
            if (abortGeneration === seen) return false
            seen = abortGeneration
            return true
          }
        })(),
      })
      return handle.stop
    },

    async exportSession(path: string, header: SessionFileHeader): Promise<SessionFileResult> {
      // The file is the archive of the session: every branch's whole history, not the active context.
      return writeSessionTree(path, header, await readAll(branches, ctx))
    },

    async fork(lineId: string, header: SessionFileHeader): Promise<number> {
      return Number((await forkAtLine(branches, header, lineId, ctx)).id)
    },

    async navigate(lineId: string, header: SessionFileHeader): Promise<DurableNavigation> {
      const outcome = await navigate(harness, branches, header, lineId, ctx)
      root = activeBranch(branches)
      return outcome
    },

    busy() {
      return busyWith(harness, ctx)
    },

    conversationIds(): number[] {
      return branches.map((branch) => Number(branch.id))
    },

    compact(instructions?: string): Promise<DurableCompaction> {
      return runCompaction(harness, root, instructions, ctx)
    },

    executeBash(command: string, bash?: { excludeFromContext?: boolean }): Promise<BashResult> {
      return runAndRecord(bashRunner, root, ctx, command, workspace, bash?.excludeFromContext)
    },

    async waitIdle(): Promise<void> {
      // `waitForIdle` enables scheduling before waiting (`harness.js`), so this both resumes an
      // interrupted run and settles with it.
      await harness.waitForIdle(ctx)
    },

    async close(): Promise<void> {
      bashRunner.cancelAll()
      try {
        await harness.close(ctx)
      } finally {
        await closeExtras()
      }
    },
  }
}

/** Entry kinds the adapter surface cares about (pi.* kinds are pi-durable's own). */
export const DURABLE_ENTRY_KINDS = { user: UserEntry.kind, assistant: AssistantEntry.kind } as const
