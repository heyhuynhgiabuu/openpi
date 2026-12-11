/**
 * SESSION_READY can reach a freshly loaded renderer before Solid has subscribed (main re-sends it
 * on `did-finish-load`, the renderer subscribes in `onSettled`). The preload runs before any page
 * script, so it listens immediately and replays a payload that arrived with no subscriber.
 */

type Listener<T> = (payload: T) => void

export interface ReplayChannel<T> {
  subscribe(listener: Listener<T>): () => void
}

export function createReplayChannel<T>(
  listen: (onRaw: (raw: unknown) => void) => void,
  parse: (raw: unknown) => T | null
): ReplayChannel<T> {
  const listeners = new Set<Listener<T>>()
  // Set only while nobody was listening; cleared once a newer payload is delivered live.
  let undelivered: T | null = null

  listen((raw) => {
    const payload = parse(raw)
    if (payload === null) return
    if (listeners.size === 0) {
      undelivered = payload
      return
    }
    undelivered = null
    for (const listener of [...listeners]) listener(payload)
  })

  return {
    subscribe(listener) {
      listeners.add(listener)
      const pending = undelivered
      if (pending !== null) {
        queueMicrotask(() => {
          if (listeners.has(listener) && undelivered === pending) listener(pending)
        })
      }
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
