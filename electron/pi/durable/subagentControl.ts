import type { Context } from '@earendil-works/chord/context'
import {
  AssistantEntry,
  SubmissionSettled,
  defineDoc,
  defineSignal,
  defineTask,
  type ConversationId,
  type Harness,
  type SettledSubmissionRecord,
  type SignalKey,
  type TaskId,
} from '@earendil-works/pi-durable'
import { arr, num, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { conversationIdOf } from './ids'
import { messageText } from './text'

export const SUBAGENT_SETTLED_KIND = 'openpi.subagent.settled'
export type SubagentSettledPayload = {
  [key: string]: string | number | boolean | null
  name: string
  conversationId: number
  turnKey: string
  status: string
  settledAt: number
}
const MAX_SUBAGENT_WAKEUPS = 5
const ANSWER_PREVIEW_MAX = 4000
export type BackgroundSubagentOutcome = {
  status: 'done' | 'unanswered'
  turnKey: string
  reason?: string
  answerPreview?: string
  settledAt: number
}
export type BackgroundSubagentEntry = {
  name: string
  conversationId: ConversationId
  anchorTaskId: TaskId
  spawnTaskId: TaskId
  preset: string | null
  status: 'running' | 'stopped'
  startedAt?: number
  pendingTurnKeys?: string[]
  wakeSeq?: number
  completedTurns?: number
  wakeupCount?: number
  lastOutcome?: BackgroundSubagentOutcome
}
export type SubagentRegistryState = { agents: Record<string, BackgroundSubagentEntry> }

export const SubagentRegistryDoc = defineDoc<SubagentRegistryState>({
  kind: 'openpi.subagents.registry',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ agents: {} }),
  checkpointWhen: () => false,
})

export const StopSubagentSignal = defineSignal({
  name: 'openpi.subagent.stop',
  version: 1,
  schema: obj({ reason: str() }),
})

export const WakeAnchorSignal = defineSignal({
  name: 'openpi.subagent.wake',
  version: 1,
  schema: obj({ key: str() }),
})

export const spawnParams = obj({
  name: str({ description: 'Unique name for the background subagent', minLength: 1 }),
  task: str({ description: 'Initial task prompt for the background subagent', minLength: 1 }),
  preset: opt(str({ description: 'Optional agent preset name from .pi/agents/*.md' })),
})
export const spawnOutput = obj({ name: str(), conversationId: num(), status: str() })
export const messageParams = obj({
  name: str({ description: 'Name of the background subagent', minLength: 1 }),
  message: str({ description: 'Message to send to the subagent', minLength: 1 }),
  mode: opt(oneOf(['steer', 'followUp'])),
})
export const messageOutput = obj({ name: str(), conversationId: num(), status: str() })
export const stopParams = obj({
  name: str({ description: 'Name of the background subagent to stop', minLength: 1 }),
})
export const stopOutput = obj({ name: str(), conversationId: num(), status: str() })
export const listOutput = obj({
  subagents: arr(
    obj({
      name: str(),
      conversationId: num(),
      status: str(),
      preset: opt(str()),
      completedTurns: opt(num()),
      lastStatus: opt(str()),
      lastReason: opt(str()),
      lastAnswer: opt(str()),
    })
  ),
})

export function subagentWakeKey(seq: number): string {
  return `wake:${seq}`
}

function formatSubagentWakeText(
  name: string,
  status: 'done' | 'unanswered',
  answerPreview?: string,
  reason?: string
): string {
  if (status === 'done') {
    const body = answerPreview ? `\n\n${answerPreview}` : ''
    return `[Background subagent "${name}" completed]${body}`
  }
  const detail = reason ? ` (${reason})` : ''
  return `[Background subagent "${name}" ended without an answer${detail}]`
}

/**
 * Long-lived background anchor task owning a background subagent's child conversation.
 * Listens on all in-flight `SubmissionSettled` turn keys (arbitrary order, zero sequential
 * deadlock), updates `SubagentRegistryDoc` guarded by `anchorTaskId === task.id`, and wakes
 * the parent conversation via a bounded follow-up input (`openpi.subagent.settled`).
 */
export const SubagentAnchorTask = defineTask<
  { name: string },
  { phase: 'parked'; nextWakeSeq?: number },
  null
>({
  name: 'openpi.subagent.anchor',
  version: 1,
  initial: () => ({ phase: 'parked', nextWakeSeq: 1 }),
  phases: {
    parked: async (task, runtime, context) => {
      const stopSignal = await runtime.readSignal(StopSubagentSignal, 'stop', context)
      if (stopSignal?.kind === 'value') {
        await runtime.commit(
          () => ({ status: 'terminal', outcome: { status: 'completed', result: null } }),
          context
        )
        return
      }

      const regSnap = await runtime.snapshot(SubagentRegistryDoc, task.conversationId, context)
      const entry =
        regSnap && Object.hasOwn(regSnap.agents, task.input.name)
          ? regSnap.agents[task.input.name]
          : undefined
      const ownsEntry = entry?.anchorTaskId === task.id
      const pendingKeys = ownsEntry ? [...(entry.pendingTurnKeys ?? [])] : []

      const settledTurns: Array<{ key: string; value: SettledSubmissionRecord }> = []
      for (const key of pendingKeys) {
        const sig = await runtime.readSignal(SubmissionSettled, key, context)
        if (sig?.kind === 'value') settledTurns.push({ key, value: sig.value })
      }

      const nextWakeSeq = Math.max(
        task.state.checkpoint.nextWakeSeq ?? 1,
        (entry?.wakeSeq ?? 0) + 1
      )
      if (settledTurns.length > 0 && ownsEntry) {
        const parentConv = await runtime.conversation(task.conversationId, context)
        const now = runtime.now()
        // Process ONE settled turn per `runtime.commit` because `parentConv.admit(tx, ...)`
        // reads before writing — calling `admit` twice in one tx triggers `ReadAfterWrite`.
        for (let i = 0; i < settledTurns.length; i += 1) {
          const { key, value: settled } = settledTurns[i]
          const isLast = i === settledTurns.length - 1
          let parked = false
          await runtime.commit(async (tx) => {
            const reg = await tx.doc(SubagentRegistryDoc, task.conversationId)
            const current = Object.hasOwn(reg.agents, task.input.name)
              ? reg.agents[task.input.name]
              : undefined
            if (!current || current.anchorTaskId !== task.id) {
              parked = true
              return {
                status: 'sleeping' as const,
                signals: [StopSubagentSignal.key('stop')],
                checkpoint: { phase: 'parked' as const, nextWakeSeq },
              }
            }

            let answerPreview: string | undefined
            if (settled.status === 'done' && settled.type === 'input') {
              const assistant = await tx.entry(AssistantEntry, settled.answer)
              const text = messageText(assistant?.model?.[0])
              if (text) answerPreview = text.slice(0, ANSWER_PREVIEW_MAX)
            }
            const reason =
              settled.status === 'unanswered' && 'reason' in settled ? settled.reason : undefined
            const data: SubagentSettledPayload = {
              name: task.input.name,
              conversationId: Number(settled.conversationId),
              turnKey: key,
              status: settled.status,
              settledAt: now,
            }
            const outcome: BackgroundSubagentOutcome = {
              status: settled.status,
              turnKey: key,
              settledAt: now,
            }
            if (reason !== undefined) {
              data.reason = reason
              outcome.reason = reason
            }
            if (answerPreview !== undefined) {
              data.answerPreview = answerPreview
              outcome.answerPreview = answerPreview
            }
            current.completedTurns = (current.completedTurns ?? 0) + 1
            current.lastOutcome = outcome

            const wakeups = current.wakeupCount ?? 0
            if (parentConv && wakeups < MAX_SUBAGENT_WAKEUPS) {
              current.wakeupCount = wakeups + 1
              await parentConv.admit(tx, {
                type: 'input',
                content: formatSubagentWakeText(
                  task.input.name,
                  settled.status,
                  answerPreview,
                  reason
                ),
                whenBusy: 'followUp',
                onAbort: 'keep',
                requestId: `subagent-settled:${task.id}:${key}`,
                entry: { kind: SUBAGENT_SETTLED_KIND, data },
              })
            } else {
              await tx.appendEntry(task.conversationId, { kind: SUBAGENT_SETTLED_KIND, data })
            }

            current.pendingTurnKeys = (current.pendingTurnKeys ?? []).filter((k) => k !== key)
            if (!isLast) return undefined
            const wakeNext = Math.max(nextWakeSeq, (current.wakeSeq ?? 0) + 1)
            const signals: SignalKey<unknown>[] = [
              StopSubagentSignal.key('stop'),
              WakeAnchorSignal.key(subagentWakeKey(wakeNext)),
              ...current.pendingTurnKeys.map((k) => SubmissionSettled.key(k)),
            ]
            return {
              status: 'sleeping' as const,
              signals,
              checkpoint: { phase: 'parked' as const, nextWakeSeq: wakeNext },
            }
          }, context)
          if (parked) break
        }
        return
      }

      const signals: SignalKey<unknown>[] = [
        StopSubagentSignal.key('stop'),
        WakeAnchorSignal.key(subagentWakeKey(nextWakeSeq)),
        ...pendingKeys.map((k) => SubmissionSettled.key(k)),
      ]
      await runtime.commit(
        () => ({ status: 'sleeping', signals, checkpoint: { phase: 'parked', nextWakeSeq } }),
        context
      )
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context),
})

export async function stopBackgroundSubagent(
  harness: Harness,
  parentConversationId: number,
  selector: { name?: string; childConversationId?: number },
  ctx: Context
): Promise<{ stopped: boolean; name?: string; conversationId?: number }> {
  const parentId = conversationIdOf(parentConversationId)
  const reg = await harness.snapshot(SubagentRegistryDoc, parentId, ctx)
  const target = Object.values(reg?.agents ?? {}).find(
    (e) =>
      (selector.name !== undefined || selector.childConversationId !== undefined) &&
      (selector.name === undefined || e.name === selector.name) &&
      (selector.childConversationId === undefined ||
        Number(e.conversationId) === selector.childConversationId)
  )
  if (!target) return { stopped: false }

  await harness.commit(async (tx) => {
    await tx.signal(target.anchorTaskId, StopSubagentSignal, 'stop', { reason: 'stopped' })
    const doc = await tx.doc(SubagentRegistryDoc, parentId)
    const existing = Object.hasOwn(doc.agents, target.name) ? doc.agents[target.name] : undefined
    if (existing && existing.anchorTaskId === target.anchorTaskId) existing.status = 'stopped'
  }, ctx)
  const child = await harness.conversation(target.conversationId, ctx)
  await child?.abort(ctx, { background: true })
  return { stopped: true, name: target.name, conversationId: Number(target.conversationId) }
}
