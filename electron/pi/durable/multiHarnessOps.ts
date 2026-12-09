import type { Context } from '@earendil-works/chord/context'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import {
  UsageDoc,
  type Conversation,
  type Harness,
  type SettledSubmissionRecord,
} from '@earendil-works/pi-durable'
import { runAndRecord, type BashRunner } from './bash'
import { forkAtLine, navigate, readAll } from './branches'
import { runCompaction } from './compaction'
import type { QueuedTexts } from './queued'
import { writeSessionTree, type SessionFileHeader } from './sessionFile'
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
  abortRequested: boolean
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
  return runAndRecord(runner, entry.conversation, ctx, command, entry.cwd, excludeFromContext)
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
  ctx: Context
) {
  const branchesCopy = [...entry.branches]
  const result = await navigate(harness, branchesCopy, header, lineId, ctx)
  const nextActive = branchesCopy.at(-1) ?? entry.conversation
  if (nextActive !== entry.conversation) {
    registerBranch(nextActive, entry.cwd, branchesCopy)
  }
  return { result, activeConversationId: Number(nextActive.id) }
}

export async function exportTrackedConversation(
  entry: TrackedConversation,
  targetPath: string,
  header: SessionFileHeader,
  ctx: Context
) {
  return writeSessionTree(targetPath, header, await readAll(entry.branches, ctx))
}
