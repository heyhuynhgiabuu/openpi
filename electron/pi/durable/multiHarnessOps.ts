import { randomUUID } from 'node:crypto'
import type { Context } from '@earendil-works/chord/context'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import {
  UsageDoc,
  type Conversation,
  type Harness,
  type SettledSubmissionRecord,
  type Storage,
  type UserInput,
} from '@earendil-works/pi-durable'
import type { AbortSubmissionResult } from '../../../src/lib/ipc'
import { runAndRecord, type BashRunner } from './bash'
import { forkAtLeaf, forkAtLine, navigate } from './branches'
import { conversationIdOf, submissionIdOf } from './ids'
import { runCompaction } from './compaction'
import { effectiveAgentCwd } from './multiHarnessEnv'
import type { QueuedTextInput, QueuedTexts } from './queued'
import type { SessionFileHeader } from './sessionFile'
import { computeStats, SESSION_NAME_KIND } from './stats'
import { countLifetimeTurnsAndTools } from './statsMetrics'
import { collectOwnedConversationIds } from './subagentOwnership'
import type { DurableModelRef, DurableSubmitResult } from './types'
import { answerText } from './view'

/**
 * Conversation-level execution helpers for `MultiDurableHarness`.
 * Zero `electron` or legacy SDK imports.
 */

export interface TrackedConversation {
  conversation: Conversation
  cwd: string
  branches: Conversation[]
  queued: QueuedTexts
  /**
   * Incremented on every abort(). A shared "consumed once" boolean lets
   * whichever subscription polls first eat the flag — with two subscribers
   * (foreground + activity tracker) the loser reports "Agent complete"
   * instead of "Agent stopped". Each subscription snapshots the generation
   * at subscribe time and reports aborted once when it advances.
   */
  abortGeneration: number
}

export async function settledSubmitResult(
  conversation: Conversation,
  settled: SettledSubmissionRecord,
  ctx: Context
): Promise<DurableSubmitResult> {
  if (settled.status !== 'done' || settled.type !== 'input') {
    const unresolved: DurableSubmitResult = { status: settled.status }
    if ('reason' in settled && settled.reason !== undefined) {
      unresolved.reason = String(settled.reason)
    }
    return unresolved
  }
  const view = await conversation.context(ctx)
  const answer = answerText(view.entries, settled.answer)
  return answer === undefined ? { status: 'done' } : { status: 'done', answerText: answer }
}

export async function promptConversation(
  entry: TrackedConversation,
  content: UserInput,
  ctx: Context,
  requestId?: string
): Promise<DurableSubmitResult> {
  const effectiveRequestId = requestId ?? `prompt:${Number(entry.conversation.id)}:${randomUUID()}`
  const submission = await entry.conversation.submit(
    { type: 'input', content, requestId: effectiveRequestId },
    ctx
  )
  return settledSubmitResult(entry.conversation, await submission.wait(ctx), ctx)
}

// The queue tracker displays strings — image input falls back to its label.
function queueLabel(content: UserInput, displayText?: QueuedTextInput): QueuedTextInput {
  if (displayText !== undefined) return displayText
  return typeof content === 'string' ? content : '[image input]'
}

export async function queueConversation(
  entry: TrackedConversation,
  content: UserInput,
  mode: 'steer' | 'followUp',
  ctx: Context,
  displayText?: QueuedTextInput,
  requestId?: string
) {
  const label = entry.queued.expect(queueLabel(content, displayText))
  const effectiveRequestId =
    requestId ?? `queue:${Number(entry.conversation.id)}:${mode}:${randomUUID()}`
  let submission: Awaited<ReturnType<Conversation['submit']>>
  try {
    submission = await entry.conversation.submit(
      { type: 'input', content, whenBusy: mode, requestId: effectiveRequestId },
      ctx
    )
  } catch (error) {
    entry.queued.cancel(label)
    throw error
  }
  const id = Number(submission.id)
  entry.queued.bind(id, label)
  const forget = (): void => entry.queued.forget(id)
  const settled = submission.wait(ctx).then((s) => settledSubmitResult(entry.conversation, s, ctx))
  settled.then(forget, forget)
  return { settled }
}

export async function abortQueuedSubmission(
  harness: Harness,
  entry: TrackedConversation | undefined,
  submissionId: number,
  ctx: Context
): Promise<AbortSubmissionResult> {
  if (!entry) return { status: 'not_found' }
  const status = await harness.abortSubmission(
    submissionIdOf(submissionId),
    ctx,
    entry.conversation.id
  )
  if (status === 'aborted') entry.queued.forget(submissionId)
  return { status }
}

export async function statsForConversation(
  harness: Harness,
  storage: Storage,
  entry: TrackedConversation,
  ctx: Context
) {
  const [usage, view, lifetimeMetrics, childIds] = await Promise.all([
    harness.snapshot(UsageDoc, entry.conversation.id, ctx),
    entry.conversation.context(ctx),
    countLifetimeTurnsAndTools(entry.conversation, ctx),
    collectOwnedConversationIds(storage, entry.conversation.id, ctx),
  ])
  const subagentLedgers =
    childIds.length > 0
      ? await Promise.all(childIds.map((id) => harness.snapshot(UsageDoc, id, ctx)))
      : []
  return computeStats(usage ?? UsageDoc.definition.initial(), view.entries, view.messages.length, {
    lifetimeMetrics,
    subagentLedgers,
  })
}

export async function setConversationName(
  entry: TrackedConversation,
  name: string,
  ctx: Context
): Promise<void> {
  const submission = await entry.conversation.submit(
    { type: 'write', entry: { kind: SESSION_NAME_KIND, data: { name } } },
    ctx
  )
  await submission.wait(ctx)
}

export function compactConversation(
  harness: Harness,
  entry: TrackedConversation,
  instructions: string | undefined,
  ctx: Context
) {
  return runCompaction(harness, entry.conversation, instructions, ctx)
}

export function bashInConversation(
  runner: BashRunner,
  entry: TrackedConversation,
  command: string,
  excludeFromContext: boolean | undefined,
  ctx: Context
) {
  return runAndRecord(
    runner,
    entry.conversation,
    ctx,
    command,
    effectiveAgentCwd(entry.cwd),
    excludeFromContext
  )
}

export async function configureConversation(
  entry: TrackedConversation,
  change: { model?: DurableModelRef; thinkingLevel?: ModelThinkingLevel },
  ctx: Context
): Promise<void> {
  await entry.conversation.configure(change, ctx)
}

export async function forkTrackedConversation(
  entry: TrackedConversation,
  lineId: string | undefined,
  header: SessionFileHeader,
  register: (conversation: Conversation, cwd: string) => TrackedConversation,
  ctx: Context
): Promise<number> {
  const forked = lineId
    ? await forkAtLine(entry.branches, header, lineId, ctx)
    : await forkAtLeaf(entry.branches, ctx)
  register(forked, entry.cwd)
  return Number(forked.id)
}

export async function navigateTrackedConversation(
  harness: Harness,
  entry: TrackedConversation,
  lineId: string,
  header: SessionFileHeader,
  registerBranch: (conversation: Conversation, cwd: string, branches: Conversation[]) => void,
  ctx: Context,
  onBranchCreated?: (conversationId: number, cwd: string) => Promise<void>
) {
  const branchesCopy = [...entry.branches]
  const result = await navigate(harness, branchesCopy, header, lineId, ctx)
  const nextActive = branchesCopy.at(-1) ?? entry.conversation
  if (nextActive !== entry.conversation) {
    if (onBranchCreated) await onBranchCreated(Number(nextActive.id), entry.cwd)
    registerBranch(nextActive, entry.cwd, branchesCopy)
  }
  return { result, activeConversationId: Number(nextActive.id) }
}

export async function hydrateBranchConversations(
  harness: Harness,
  activeConv: Conversation,
  branchConversationIds: readonly number[] | undefined,
  currentBranches: readonly Conversation[] | undefined,
  ctx: Context
): Promise<Conversation[]> {
  const activeId = Number(activeConv.id)
  const orderedIds: number[] = []
  const seen = new Set<number>()
  for (const id of branchConversationIds ?? []) {
    if (id === activeId || seen.has(id)) continue
    seen.add(id)
    orderedIds.push(id)
  }
  for (const branch of currentBranches ?? []) {
    const id = Number(branch.id)
    if (id === activeId || seen.has(id)) continue
    seen.add(id)
    orderedIds.push(id)
  }
  const byId = new Map<number, Conversation>()
  for (const branch of currentBranches ?? []) byId.set(Number(branch.id), branch)
  const hydrated: Conversation[] = []
  for (const id of orderedIds) {
    const found = byId.get(id) ?? (await harness.conversation(conversationIdOf(id), ctx))
    if (found) hydrated.push(found)
  }
  hydrated.push(activeConv)
  return hydrated
}

export async function openTrackedConversation(
  harness: Harness,
  tracked: Map<number, TrackedConversation>,
  input: { conversationId: number; cwd: string; branchConversationIds?: number[] },
  register: (conv: Conversation, cwd: string, branches?: Conversation[]) => TrackedConversation,
  ctx: Context,
  beforeResume?: (entry: TrackedConversation) => Promise<void>
): Promise<TrackedConversation> {
  const existing = tracked.get(input.conversationId)
  if (existing) {
    existing.cwd = input.cwd
    if (input.branchConversationIds?.length) {
      existing.branches = await hydrateBranchConversations(
        harness,
        existing.conversation,
        input.branchConversationIds,
        existing.branches,
        ctx
      )
    }
    if (beforeResume) await beforeResume(existing)
    return existing
  }
  const conv = await harness.conversation(conversationIdOf(input.conversationId), ctx)
  if (!conv) throw new Error(`Durable conversation ${input.conversationId} not found in store`)
  const branches = await hydrateBranchConversations(
    harness,
    conv,
    input.branchConversationIds,
    undefined,
    ctx
  )
  // Register & reconcile MCP isolation BEFORE resuming so resumed tasks see exact cwd/env/MCPs.
  const entry = register(conv, input.cwd, branches)
  if (beforeResume) await beforeResume(entry)
  harness.resume()
  return entry
}
