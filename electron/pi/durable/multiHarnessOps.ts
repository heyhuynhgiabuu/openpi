import type { Context } from '@earendil-works/chord/context'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import {
  UsageDoc,
  type Conversation,
  type Harness,
  type SettledSubmissionRecord,
  type Storage,
} from '@earendil-works/pi-durable'
import { runAndRecord, type BashRunner } from './bash'
import { forkAtLine, navigate, readAll } from './branches'
import { conversationIdOf } from './ids'
import { runCompaction } from './compaction'
import { effectiveAgentCwd } from './multiHarnessEnv'
import type { QueuedTexts } from './queued'
import { writeSessionTree, type SessionFileHeader } from './sessionFile'
import { buildDurableSessionTrajectory, buildDurableSessionTree } from './sessionMapProjection'
import { computeStats, SESSION_NAME_KIND } from './stats'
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
  text: string,
  ctx: Context
): Promise<DurableSubmitResult> {
  const submission = await entry.conversation.submit({ type: 'input', content: text }, ctx)
  return settledSubmitResult(entry.conversation, await submission.wait(ctx), ctx)
}

export async function queueConversation(
  entry: TrackedConversation,
  text: string,
  mode: 'steer' | 'followUp',
  ctx: Context
) {
  entry.queued.expect(text)
  let submission: Awaited<ReturnType<Conversation['submit']>>
  try {
    submission = await entry.conversation.submit(
      { type: 'input', content: text, whenBusy: mode },
      ctx
    )
  } catch (error) {
    entry.queued.cancel(text)
    throw error
  }
  const id = Number(submission.id)
  entry.queued.bind(id, text)
  const forget = (): void => entry.queued.forget(id)
  const settled = submission.wait(ctx).then((s) => settledSubmitResult(entry.conversation, s, ctx))
  settled.then(forget, forget)
  return { settled }
}

export async function statsForConversation(
  harness: Harness,
  entry: TrackedConversation,
  ctx: Context
) {
  const [usage, view] = await Promise.all([
    harness.snapshot(UsageDoc, entry.conversation.id, ctx),
    entry.conversation.context(ctx),
  ])
  return computeStats(usage ?? UsageDoc.definition.initial(), view.entries, view.messages.length)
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
  lineId: string,
  header: SessionFileHeader,
  register: (conversation: Conversation, cwd: string) => TrackedConversation,
  ctx: Context
): Promise<number> {
  const forked = await forkAtLine(entry.branches, header, lineId, ctx)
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
  ctx: Context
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
  harness.resume()
  return register(conv, input.cwd, branches)
}

export async function exportTrackedConversation(
  entry: TrackedConversation,
  targetPath: string,
  header: SessionFileHeader,
  ctx: Context
) {
  return writeSessionTree(targetPath, header, await readAll(entry.branches, ctx))
}

export async function treeForTrackedConversation(
  entry: TrackedConversation,
  sessionPath: string,
  header: SessionFileHeader,
  leafId: string | undefined,
  ctx: Context
) {
  return buildDurableSessionTree({
    sessionPath,
    header,
    histories: await readAll(entry.branches, ctx),
    leafId,
  })
}

export async function resolveSubagentOwnershipInStore(
  storage: Storage,
  conversationId: number,
  ctx: Context
): Promise<{ rootConversationId: number; ownerTaskId: number } | null> {
  const first = await storage.conversation(conversationIdOf(conversationId), ctx)
  if (!first?.owner) return null
  const ownerTaskId = Number(first.owner.taskId)
  const visited = new Set<number>([conversationId])
  let cursor = Number(first.owner.conversationId)
  for (let depth = 0; depth < 16; depth += 1) {
    if (visited.has(cursor)) return null
    visited.add(cursor)
    const current = await storage.conversation(conversationIdOf(cursor), ctx)
    if (!current) return null
    if (!current.owner) return { rootConversationId: Number(current.id), ownerTaskId }
    cursor = Number(current.owner.conversationId)
  }
  return null
}

export async function trajectoryForTrackedConversation(
  entry: TrackedConversation,
  sessionPath: string,
  header: SessionFileHeader,
  leafId: string | undefined,
  ctx: Context
) {
  return buildDurableSessionTrajectory({
    sessionPath,
    header,
    histories: await readAll(entry.branches, ctx),
    leafId,
  })
}
