import { describe, expect, it } from 'vitest'

import {
  endActivityRemovals,
  removeActivityEntries,
  withActivityRestoreOnFailure,
} from '../electron/session/activityLifecycle'
import type { DurableMainHost } from '../electron/session/durableMainTypes'

function makeHost(opened: number[] = []) {
  const events: string[] = []
  const openedSet = new Set(opened)
  // SAFETY: the lifecycle helpers only call removeActivity/restoreActivity/endRemoval.
  const host = {
    removeActivity: async (id: number) => {
      events.push(`remove:${id}`)
      return openedSet.delete(id)
    },
    restoreActivity: async (id: number) => {
      events.push(`restore:${id}`)
      openedSet.add(id)
    },
    endRemoval: (id: number) => {
      events.push(`end:${id}`)
    },
  } as unknown as DurableMainHost
  return { host, events }
}

describe('activityLifecycle removal marks', () => {
  it('clears every removed id after a successful mutation, restoring only the opened subset on failure', async () => {
    const { host, events } = makeHost([1])
    const removedIds = await removeActivityEntries(host, [1, 2, 3])
    expect(removedIds).toEqual([1])

    const result = await withActivityRestoreOnFailure(host, [1, 2, 3], removedIds, async () => 'ok')
    expect(result).toBe('ok')
    expect(events).toEqual(['remove:1', 'remove:2', 'remove:3', 'end:1', 'end:2', 'end:3'])
  })

  it('restores before releasing the marks on failure, and the mutation error still propagates', async () => {
    const { host, events } = makeHost([1])
    const removedIds = await removeActivityEntries(host, [1, 2, 3])
    events.length = 0

    await expect(
      withActivityRestoreOnFailure(host, [1, 2, 3], removedIds, async () => {
        throw new Error('index write failed')
      })
    ).rejects.toThrow('index write failed')
    expect(events).toEqual(['restore:1', 'end:1', 'end:2', 'end:3'])
  })

  it('tolerates a missing host and a throwing endRemoval without masking the result', async () => {
    await expect(withActivityRestoreOnFailure(null, [1], [], async () => 'ok')).resolves.toBe('ok')
    endActivityRemovals(null, [1])

    const broken = makeHost()
    // SAFETY: same narrow surface as makeHost, with endRemoval made to throw.
    const host = {
      ...broken.host,
      endRemoval: () => {
        throw new Error('closing')
      },
    } as unknown as DurableMainHost
    endActivityRemovals(host, [1])
  })
})
