import type { Context } from '@earendil-works/chord/context'
import type {
  Conversation,
  ConversationView,
  EntryRecord,
  Harness,
  TranscriptView,
} from '@earendil-works/pi-durable'
import { ConversationTranscript } from '@earendil-works/pi-durable'
import { conversationIdOf } from './ids'
import { createLiveProjection, type LiveProjectionOptions, type WireEvent } from './liveProjection'

/**
 * Native pi-durable 1.8 event stream over `Conversation.watch()` + `ConversationTranscript`.
 *
 * `pi-durable@1.5+` removed `watchEvents()` in favor of structural `ConversationView` snapshots
 * (`entries` + `LiveDoc` + `InboxDoc`). `ConversationTranscript` merges windowed entries without
 * losing history across window slides, and `createLiveProjection` derives the renderer events.
 */

export interface EventSink {
  (event: WireEvent): void
}

export interface DurableEventsHandle {
  /** Detach from the conversation; safe to call twice. */
  stop: () => Promise<void>
}

export async function attachDurableEvents(
  conversation: Conversation,
  context: Context,
  sink: EventSink,
  options: LiveProjectionOptions = {}
): Promise<DurableEventsHandle> {
  const handle = await conversation.watch(context, { min: 50, max: 100 })
  const transcript = new ConversationTranscript(
    (query, limit, loadCtx) => conversation.entries(query, limit, undefined, loadCtx),
    { pageSize: 100 }
  )
  const project = createLiveProjection(options)
  const seenEntries = new Set<number>()
  let stopped = false

  const emitFromTranscript = (merged: TranscriptView, seedOnly: boolean): void => {
    if (stopped) return
    const entries: EntryRecord[] = []
    for (const item of merged.items) {
      if (item.kind !== 'entry') continue
      const id = Number(item.entry.id)
      if (seenEntries.has(id)) continue
      seenEntries.add(id)
      entries.push(item.entry)
    }
    const events = seedOnly ? project(merged.docs, [], entries) : project(merged.docs, entries)
    for (const event of events) {
      if (stopped) return
      sink(event)
    }
  }

  const processView = async (view: ConversationView, seedOnly: boolean): Promise<void> => {
    if (stopped) return
    let merged = transcript.merge(view)
    // Backfill any gap caused by a burst > 50 entries between watch ticks.
    for (const item of merged.items) {
      if (stopped) return
      if (item.kind === 'gap') {
        merged = await transcript.fillGap(item, context)
      }
    }
    emitFromTranscript(merged, seedOnly)
  }

  await processView(handle.value, true)
  handle.start(async (call) => {
    if (stopped) return
    if (call.kind === 'value') {
      await processView(call.value, false)
    }
  })

  return {
    async stop(): Promise<void> {
      if (stopped) return
      stopped = true
      await handle.stop()
    },
  }
}

/**
 * Watch ANY conversation — tracked or not (e.g. a subagent child) — for its
 * run-settle event. The browser-agent lock relies on this: a conversation that
 * acquires control must release it at run end even when nothing else watches.
 */
export async function watchConversationSettled(
  harness: Harness,
  context: Context,
  activeStops: Set<() => Promise<void>>,
  conversationId: number,
  onSettled: () => void
): Promise<() => Promise<void>> {
  const conversation = await harness.conversation(conversationIdOf(conversationId), context)
  if (!conversation) throw new Error(`Durable conversation ${conversationId} not found`)
  const handle = await attachDurableEvents(
    conversation,
    context,
    (event) => {
      if (event.type === 'agent_settled') onSettled()
    },
    { consumeAborted: () => false }
  )
  const stop = async (): Promise<void> => {
    activeStops.delete(stop)
    await handle.stop()
  }
  activeStops.add(stop)
  return stop
}
