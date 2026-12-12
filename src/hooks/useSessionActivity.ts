/**
 * useSessionActivity — renderer mirror of the main-process activity tracker.
 * Seeds from SESSION_ACTIVITY_SNAPSHOT (which rehydrates the inbox after a
 * renderer reload — the tracker in main survives it) and applies
 * SESSION_ACTIVITY_UPDATE pushes keyed by conversationId.
 */
import { createSignal, onSettled } from 'solid-js'
import type { ActivityEntry } from '../lib/ipc'

export function useSessionActivity(): () => ActivityEntry[] {
  const [entries, setEntries] = createSignal<ActivityEntry[]>([])

  onSettled(() => {
    // Any update that races the snapshot fetch wins: it lands in `entries`
    // before the promise resolves, and the merge below re-applies it on top.
    void window.openpi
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

    return window.openpi.onSessionActivityUpdate((entry) => {
      setEntries((prev) => [
        ...prev.filter((e) => e.conversationId !== entry.conversationId),
        entry,
      ])
    })
  })

  return entries
}
