/**
 * liveSettle.ts — run-boundary bookkeeping for `createLiveProjection`: run
 * failure diagnostics, agent_end / agent_settled emission, and the pending
 * settle that waits for queued follow-ups to drain.
 */
import type { Message } from '@earendil-works/pi-ai'
import type { ParsedLiveState } from './liveDocs'
import type { WireEvent } from './liveTools'

export interface RunSettleState {
  /** taskId of the run currently in flight; undefined when idle. */
  activeRunTaskId: number | undefined
  /** A run ended while follow-ups were still queued — settle once they drain. */
  pendingSettle: boolean
  pendingSettleTaskId: number | undefined
  /** Messages committed during the active run, replayed onto agent_end. */
  runMessages: Message[]
}

export const createRunSettleState = (): RunSettleState => ({
  activeRunTaskId: undefined,
  pendingSettle: false,
  pendingSettleTaskId: undefined,
  runMessages: [],
})

/**
 * `runFailure` on the settle event only when the failed run is the one that
 * just ended (taskId match) — a stale failure from an earlier run must not
 * poison a clean settle. 'aborted' travels via the aborted flag instead.
 */
export const settleRunFailure = (liveDocs: ParsedLiveState, endedTaskId: number | undefined) => {
  const failure = liveDocs.runFailure
  if (!failure || endedTaskId === undefined || failure.taskId !== endedTaskId) return {}
  if (failure.reason === 'aborted') return {}
  const runFailure =
    failure.detail === undefined
      ? { reason: failure.reason }
      : { reason: failure.reason, detail: failure.detail }
  return { runFailure }
}

/** faulted/orphaned surface as extension_error before the settle. */
export function projectRunFailureDiagnostic(
  newRunFailure: ParsedLiveState['runFailure'],
  out: WireEvent[]
): void {
  if (
    newRunFailure &&
    (newRunFailure.reason === 'faulted' || newRunFailure.reason === 'orphaned')
  ) {
    out.push({
      type: 'extension_error',
      extensionPath: 'pi-durable',
      event: newRunFailure.reason,
      error: newRunFailure.detail ?? newRunFailure.reason,
    })
  }
}

/**
 * Run end / settle. `endRun` tears down turn+tool state in the caller before
 * agent_end is emitted.
 */
export function projectRunEnd(
  state: RunSettleState,
  live: ParsedLiveState,
  inboxPending: number,
  consumeAborted: (() => boolean) | undefined,
  endRun: (out: WireEvent[]) => void,
  out: WireEvent[]
): void {
  const nextRunTaskId = live.run?.taskId
  if (nextRunTaskId === undefined && state.activeRunTaskId !== undefined) {
    endRun(out)
    const endedTaskId = state.activeRunTaskId
    out.push({ type: 'agent_end', messages: state.runMessages, willRetry: false })
    state.runMessages = []
    state.activeRunTaskId = undefined
    if (inboxPending === 0) {
      const aborted = (consumeAborted?.() ?? false) || live.runFailure?.reason === 'aborted'
      out.push({ type: 'agent_settled', aborted, ...settleRunFailure(live, endedTaskId) })
    } else {
      state.pendingSettle = true
      state.pendingSettleTaskId = endedTaskId
    }
  } else if (state.pendingSettle && state.activeRunTaskId === undefined && inboxPending === 0) {
    state.pendingSettle = false
    out.push({
      type: 'agent_settled',
      aborted: consumeAborted?.() ?? false,
      ...settleRunFailure(live, state.pendingSettleTaskId),
    })
    state.pendingSettleTaskId = undefined
  }
}
