import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronState = vi.hoisted(() => ({
  isPackaged: false,
  quitHandlers: [] as Array<() => void>,
}))

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return electronState.isPackaged
    },
    on: vi.fn((event: string, handler: () => void) => {
      if (event === 'quit') electronState.quitHandlers.push(handler)
    }),
  },
}))

import { startStatusWatchers } from '../electron/services/statusWatchers'

describe('startStatusWatchers auto-update scheduling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    electronState.quitHandlers.length = 0
  })

  afterEach(() => {
    for (const handler of electronState.quitHandlers) handler()
    electronState.quitHandlers.length = 0
    vi.useRealTimers()
  })

  it('skips startup checkForAppUpdate when running unpackaged (dev)', () => {
    electronState.isPackaged = false
    const checkForAppUpdate = vi.fn(async () => undefined)
    startStatusWatchers({
      getMainWindow: () => null,
      getSessionIndex: () => null,
      checkForAppUpdate,
    })

    vi.advanceTimersByTime(5_000)
    expect(checkForAppUpdate).not.toHaveBeenCalled()
  })

  it('schedules startup checkForAppUpdate when packaged', () => {
    electronState.isPackaged = true
    const checkForAppUpdate = vi.fn(async () => undefined)
    startStatusWatchers({
      getMainWindow: () => null,
      getSessionIndex: () => null,
      checkForAppUpdate,
    })

    vi.advanceTimersByTime(3_000)
    expect(checkForAppUpdate).toHaveBeenCalledTimes(1)
  })
})
