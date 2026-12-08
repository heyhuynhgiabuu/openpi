import type { Context } from '@earendil-works/chord/context'
import type { Conversation, Harness, TaskGraph } from '@earendil-works/pi-durable'
import type { DurableView } from './types'
import { toView } from './view'

export function subscribeConversationView(
  conversation: Conversation,
  ctx: Context,
  onView: (view: DurableView) => void,
  onError?: (error: unknown) => void
): () => void {
  let stopped = false
  let stopHandle: (() => void) | undefined
  void conversation
    .watch(ctx)
    .then((handle) => {
      stopHandle = () => void handle.stop()
      if (stopped) {
        stopHandle()
        return
      }
      try {
        onView(toView(handle.value.conversation.id, handle.value.entries))
      } catch {
        stopHandle()
        return
      }
      if (stopped) return
      handle.start(async (call) => {
        if (stopped || call.kind !== 'value') return
        onView(toView(call.value.conversation.id, call.value.entries))
      })
    })
    .catch((error: unknown) => {
      if (!stopped) onError?.(error)
    })
  return () => {
    stopped = true
    stopHandle?.()
  }
}

export function subscribeTaskGraph(
  harness: Harness,
  ctx: Context,
  onGraph: (graph: TaskGraph) => void,
  onError?: (error: unknown) => void
): () => void {
  let stopped = false
  let stopHandle: (() => void) | undefined
  void harness
    .watchTaskGraph(ctx)
    .then((handle) => {
      stopHandle = () => void handle.stop()
      if (stopped) {
        stopHandle()
        return
      }
      try {
        onGraph(handle.value)
      } catch {
        stopHandle()
        return
      }
      if (stopped) return
      handle.start(async (call) => {
        if (stopped || call.kind !== 'value') return
        onGraph(call.value)
      })
    })
    .catch((error: unknown) => {
      if (!stopped) onError?.(error)
    })
  return () => {
    stopped = true
    stopHandle?.()
  }
}
