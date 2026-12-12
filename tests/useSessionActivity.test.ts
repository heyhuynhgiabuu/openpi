import { createRoot } from 'solid-js'
import { afterEach, describe, expect, it } from 'vitest'
import { useSessionActivity } from '../src/hooks/useSessionActivity'
import type { ActivityEntry } from '../src/lib/ipc'

const entry = (id: number, status: ActivityEntry['status']): ActivityEntry => ({
  conversationId: id,
  sessionPath: `durable://${id}`,
  title: `Session ${id}`,
  status,
  since: 0,
})

describe('useSessionActivity singleton', () => {
  afterEach(() => {
    // The module-level store intentionally lives past test roots; only the
    // fake API surface is reset between tests.
    delete (window as Partial<Window>).openpi
  })

  it('survives the first consumer unmounting — updates reach a later consumer', async () => {
    let push: ((entry: ActivityEntry) => void) | undefined
    const api = {
      sessionActivitySnapshot: async () => [] as ActivityEntry[],
      onSessionActivityUpdate: (cb: (entry: ActivityEntry) => void) => {
        push = cb
        return () => {
          push = undefined // dispose() actually unsubscribes
        }
      },
    }
    // SAFETY: only the two methods the hook uses are stubbed.
    ;(window as Partial<Window>).openpi = api as Window['openpi']

    let entriesA: (() => ActivityEntry[]) | undefined
    createRoot((dispose) => {
      entriesA = useSessionActivity()
      return dispose
    })()
    // Give the root's onSettled a tick to subscribe.
    await new Promise((r) => setTimeout(r, 0))
    expect(push).toBeDefined()

    // Consumer A is gone; the subscription must not die with it.
    let entriesB: (() => ActivityEntry[]) | undefined
    createRoot((dispose) => {
      entriesB = useSessionActivity()
      return dispose
    })
    expect(entriesB).toBe(entriesA)

    push?.(entry(7, 'unreviewed'))
    // Signal writes flush on the next microtask in Solid 2.
    await new Promise((r) => setTimeout(r, 0))
    expect(entriesA?.().map((e) => e.conversationId)).toEqual([7])
    expect(entriesB?.()[0]?.status).toBe('unreviewed')
  })
})
