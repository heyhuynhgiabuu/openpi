import { ipcRenderer as ipc } from 'electron'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return { ipcRenderer: new EventEmitter() }
})

import { eventsApi } from '../electron/preload/events'
import { IPC } from '../src/lib/ipc'

const update = (text: string) => ({
  todoFiles: [{ source: 'TODO.md', openCount: 1, items: [{ text, checked: false }] }],
  documents: [],
  timestamp: 1,
})

describe('preload onArtifactUpdate', () => {
  it('replays an update sent before the renderer subscribed, and drops invalid ones', async () => {
    ipc.emit(IPC.ARTIFACT_UPDATE, {}, update('early'))
    ipc.emit(IPC.ARTIFACT_UPDATE, {}, { todoFiles: 'not a list' })
    const cb = vi.fn()
    const unsubscribe = eventsApi.onArtifactUpdate(cb)
    await Promise.resolve()
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledWith(update('early'))

    ipc.emit(IPC.ARTIFACT_UPDATE, {}, update('live'))
    expect(cb).toHaveBeenLastCalledWith(update('live'))
    unsubscribe()
    ipc.emit(IPC.ARTIFACT_UPDATE, {}, update('after'))
    expect(cb).toHaveBeenCalledTimes(2)
  })
})
