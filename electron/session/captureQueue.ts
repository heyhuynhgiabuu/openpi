/**
 * captureQueue.ts — tracks fire-and-forget notification writes per
 * conversation so removing a subscription also drains writes already started.
 * Without this barrier a queued sqlite insert can commit after lifecycle
 * cleanup deleted the session's rows.
 */
export interface CaptureQueue {
  add: (conversationId: number, operation: () => Promise<void> | void) => void
  drain: (conversationId: number) => Promise<void>
}

export function createCaptureQueue(
  onError?: (conversationId: number, error: unknown) => void
): CaptureQueue {
  const pending = new Map<number, Set<Promise<void>>>()
  const report = (conversationId: number, error: unknown): void => {
    try {
      void Promise.resolve(onError?.(conversationId, error)).catch(() => undefined)
    } catch {
      // Error reporting must not turn best-effort capture into an event-stream failure.
    }
  }
  return {
    add(conversationId, operation) {
      let promise: Promise<void>
      try {
        promise = Promise.resolve(operation()).catch((error: unknown) => {
          report(conversationId, error)
        })
      } catch (error) {
        report(conversationId, error)
        return
      }
      let set = pending.get(conversationId)
      if (!set) pending.set(conversationId, (set = new Set()))
      set.add(promise)
      void promise.finally(() => {
        set.delete(promise)
        if (set.size === 0 && pending.get(conversationId) === set) pending.delete(conversationId)
      })
    },
    async drain(conversationId) {
      const set = pending.get(conversationId)
      if (!set) return
      await Promise.all([...set])
      if (pending.get(conversationId) === set) pending.delete(conversationId)
    },
  }
}
