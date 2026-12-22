import type { EntryRecord } from '@earendil-works/pi-durable'
import { NOTHING_TO_COMPACT } from './compaction'
import type { ParsedLiveState } from './liveDocs'
import type { WireEvent } from './liveTools'
import { messageText, unwrapSummary } from './text'

export interface CompactionProjector {
  seed(compactions: ParsedLiveState['compactions']): void
  onEntry(entry: EntryRecord, out: WireEvent[]): void
  sync(live: ParsedLiveState, hasQueuedWrite: boolean, out: WireEvent[]): void
}

function emitCompactionEnd(
  reason: string,
  summary: string | undefined,
  error: string | undefined,
  out: WireEvent[]
): void {
  const end: WireEvent = { type: 'compaction_end', reason, aborted: false, willRetry: false }
  if (error !== undefined) {
    end.errorMessage = error
  } else if (summary !== undefined) {
    end.result = { summary, firstKeptEntryId: '', tokensBefore: 0 }
  } else {
    end.errorMessage = NOTHING_TO_COMPACT
  }
  out.push(end)
}

/** Tracks live and InboxDoc-deferred compactions across consecutive LiveState snapshots. */
export function createCompactionProjector(): CompactionProjector {
  const active = new Map<number, string>()
  const deferred: string[] = []
  let pendingSummary: string | undefined

  return {
    seed(compactions) {
      for (const comp of compactions ?? []) active.set(comp.taskId, comp.trigger)
    },

    onEntry(entry, out) {
      const summary = unwrapSummary(messageText(entry.model?.[0]) ?? '')
      const deferredReason = deferred.shift()
      if (deferredReason !== undefined) {
        emitCompactionEnd(deferredReason, summary, undefined, out)
      } else {
        pendingSummary = summary
      }
    },

    sync(live, hasQueuedWrite, out) {
      const nextIds = new Set<number>()
      for (const comp of live.compactions ?? []) {
        nextIds.add(comp.taskId)
        if (!active.has(comp.taskId)) {
          active.set(comp.taskId, comp.trigger)
          out.push({ type: 'compaction_start', reason: comp.trigger })
        }
      }
      for (const [id, reason] of active) {
        if (nextIds.has(id)) continue
        active.delete(id)
        const failure = live.compactionFailure?.taskId === id ? live.compactionFailure : undefined
        if (failure) {
          emitCompactionEnd(reason, undefined, failure.error, out)
        } else if (pendingSummary !== undefined) {
          emitCompactionEnd(reason, pendingSummary, undefined, out)
          pendingSummary = undefined
        } else if (hasQueuedWrite) {
          deferred.push(reason)
        } else {
          emitCompactionEnd(reason, undefined, undefined, out)
        }
      }
    },
  }
}
