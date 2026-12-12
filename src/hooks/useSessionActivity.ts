/**
 * useSessionActivity — renderer mirror of the main-process activity tracker.
 * Module-level singleton: one snapshot + one subscription shared by every
 * consumer (TopBar badge, Homescreen inbox). Created inside its own
 * never-disposed root so an unmounting consumer can't kill the subscription.
 * Seeds from SESSION_ACTIVITY_SNAPSHOT (which rehydrates the inbox after a
 * renderer reload — the tracker in main survives it) and applies
 * SESSION_ACTIVITY_UPDATE pushes keyed by conversationId.
 */
import { createRoot, createSignal, onSettled, runWithOwner, type Accessor } from 'solid-js'
import type { ActivityEntry } from '../lib/ipc'

let singleton: Accessor<ActivityEntry[]> | null = null

function createActivityStore(): Accessor<ActivityEntry[]> {
  const [entries, setEntries] = createSignal<ActivityEntry[]>([])

  onSettled(() => {
    const api = window.openpi
    if (!api?.sessionActivitySnapshot || !api?.onSessionActivityUpdate) return
    // Any update that races the snapshot fetch wins: it lands in `entries`
    // before the promise resolves, and the merge below re-applies it on top.
    void api
      .sessionActivitySnapshot()
      .then((snapshot) => {
        setEntries((prev) => {
          const byId = new Map<number, ActivityEntry>()
          for (const e of snapshot) byId.set(e.conversationId, e)
          for (const e of prev) byId.set(e.conversationId, e)
          return [...byId.values()]
        })
      })
      .catch(() => undefined)

    return api.onSessionActivityUpdate((entry) => {
      setEntries((prev) => [
        ...prev.filter((e) => e.conversationId !== entry.conversationId),
        entry,
      ])
    })
  })

  return entries
}

export function useSessionActivity(): Accessor<ActivityEntry[]> {
  // runWithOwner(null) detaches the store's root from the calling consumer —
  // TopBar/Homescreen unmounting must not dispose the shared subscription.
  return (singleton ??= runWithOwner(null, () => createRoot(() => createActivityStore())))
}
