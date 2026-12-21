import type { App } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acquireDaemonLock, DaemonLockConflictError, daemonLockPath } from '../daemon/lock'
import { acquireDesktopLock, releaseDesktopLock } from '../electron/services/desktopLock'
import { registerUnifiedShutdown } from '../electron/services/mainAppShutdown'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import type { UnifiedDatabase } from '../electron/services/unifiedDb'

const dirs: string[] = []

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-desk-lock-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function createFakeApp() {
  const handlers = new Map<string, Array<(event: { preventDefault: () => void }) => void>>()
  let quitCalls = 0
  const fakeApp = {
    on(eventName: string, fn: (event: { preventDefault: () => void }) => void) {
      const list = handlers.get(eventName) ?? []
      list.push(fn)
      handlers.set(eventName, list)
      return fakeApp
    },
    quit() {
      quitCalls += 1
      for (const fn of handlers.get('quit') ?? []) {
        fn({ preventDefault: () => undefined })
      }
    },
  }
  return {
    app: fakeApp as unknown as App,
    getQuitCalls: () => quitCalls,
    emitBeforeQuit() {
      let prevented = false
      const event = {
        preventDefault: () => {
          prevented = true
        },
      }
      for (const fn of handlers.get('before-quit') ?? []) fn(event)
      return prevented
    },
    emitQuit() {
      for (const fn of handlers.get('quit') ?? []) fn({ preventDefault: () => undefined })
    },
  }
}

describe('electron/services/desktopLock', () => {
  it('acquires and idempotently releases the shared daemon.lock', () => {
    const dir = makeDir()
    const lock = acquireDesktopLock(dir, '0.11.1')
    expect(fs.existsSync(lock.lockPath)).toBe(true)
    expect(lock.lockPath).toBe(daemonLockPath(dir))

    releaseDesktopLock(lock)
    expect(fs.existsSync(lock.lockPath)).toBe(false)
    releaseDesktopLock(lock)
    releaseDesktopLock(null)
  })

  it('throws an actionable error preserving DaemonLockConflictError cause when occupied', () => {
    const dir = makeDir()
    const daemonLock = acquireDaemonLock(dir, { version: '0.11.1' })
    try {
      let caught: unknown
      try {
        acquireDesktopLock(dir, '0.11.1')
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(Error)
      const err = caught as Error
      expect(err.message).toContain(`PID ${process.pid}`)
      expect(err.message).toContain(dir)
      expect(err.cause).toBeInstanceOf(DaemonLockConflictError)
    } finally {
      daemonLock.release()
    }
  })
})

describe('registerUnifiedShutdown lock release ordering', () => {
  it('closes durable host, then unified DB, then releases lock before re-quitting', async () => {
    const events: string[] = []
    const fake = createFakeApp()
    const durable = {
      close: async () => {
        events.push('durable.close:start')
        await Promise.resolve()
        events.push('durable.close:end')
      },
    } as unknown as DurableMainHost
    const db = {
      close: async () => {
        events.push('db.close:start')
        await Promise.resolve()
        events.push('db.close:end')
      },
    } as unknown as UnifiedDatabase

    registerUnifiedShutdown(
      fake.app,
      () => durable,
      () => db,
      () => events.push('onQuit'),
      () => {
        if (!events.includes('lock.release')) events.push('lock.release')
      }
    )

    expect(fake.emitBeforeQuit()).toBe(true)
    await vi.waitFor(() => expect(fake.getQuitCalls()).toBe(1))
    expect(events).toEqual([
      'durable.close:start',
      'durable.close:end',
      'db.close:start',
      'db.close:end',
      'lock.release',
      'onQuit',
    ])
  })

  it('keeps the lock held on early quit and timeout until Electron emits quit', async () => {
    const earlyEvents: string[] = []
    const early = createFakeApp()
    registerUnifiedShutdown(
      early.app,
      () => null,
      () => null,
      () => earlyEvents.push('onQuit'),
      () => earlyEvents.push('lock.release')
    )
    expect(early.emitBeforeQuit()).toBe(false)
    expect(earlyEvents).toEqual([])
    early.emitQuit()
    expect(earlyEvents).toEqual(['onQuit', 'lock.release'])

    vi.useFakeTimers()
    const timeoutEvents: string[] = []
    const timed = createFakeApp()
    const neverDb = {
      close: () => new Promise<void>(() => undefined),
    } as unknown as UnifiedDatabase
    registerUnifiedShutdown(
      timed.app,
      () => null,
      () => neverDb,
      () => timeoutEvents.push('onQuit'),
      () => timeoutEvents.push('lock.release')
    )
    expect(timed.emitBeforeQuit()).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    await Promise.resolve()
    // Lock must NOT release while db.close() is still in flight at the timeout boundary.
    expect(timeoutEvents).toEqual([])
    await vi.runOnlyPendingTimersAsync()
    expect(timeoutEvents).toEqual(['onQuit', 'lock.release'])
  })
})
