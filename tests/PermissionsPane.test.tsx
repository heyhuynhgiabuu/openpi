// @vitest-environment jsdom
import { fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PermissionsPane } from '../src/components/customizations/PermissionsPane'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import { DEFAULT_POLICY_PREFERENCES, type PolicyPreferences } from '../src/lib/policyPreferences'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: Error) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined
  let reject: (err: Error) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setupPane() {
  setRuntimeCapabilities({ isWebMode: true, controlEnabled: true })
  const loads: Deferred<PolicyPreferences>[] = []
  const saves: Deferred<PolicyPreferences>[] = []
  const listeners = new Set<() => void>()
  const onError = vi.fn()

  vi.stubGlobal('openpi', {
    getPolicyPreferences: vi.fn(() => {
      const d = createDeferred<PolicyPreferences>()
      loads.push(d)
      return d.promise
    }),
    setPolicyPreference: vi.fn(() => {
      const d = createDeferred<PolicyPreferences>()
      saves.push(d)
      return d.promise
    }),
    setPref: vi.fn(async () => undefined),
    getPermissionSettings: vi.fn(async () => ({
      localMode: 'scoped' as const,
      remoteMode: 'scoped' as const,
      rules: [],
    })),
    setDefaultPermissionMode: vi.fn(),
    addPermissionRule: vi.fn(),
    deletePermissionRule: vi.fn(async () => true),
    onPermissionsChanged: vi.fn((cb: () => void) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    }),
  })

  const view = render(() => <PermissionsPane highlightedSectionId={null} onError={onError} />)
  const emitChanged = () => {
    for (const cb of listeners) cb()
  }

  return { view, loads, saves, onError, emitChanged }
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetRuntimeCapabilities()
})

const flushPromises = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe('PermissionsPane load/save concurrency', () => {
  it('discards a stale in-flight reload started before a save and refreshes after save', async () => {
    const { view, loads, saves, onError, emitChanged } = setupPane()

    loads[0]?.resolve(DEFAULT_POLICY_PREFERENCES)
    const toggle = await view.findByRole('switch', {
      name: /Restrict agent reads from personal folders/i,
    })
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    emitChanged()
    expect(loads).toHaveLength(2)

    fireEvent.click(toggle)
    flush()
    expect(saves).toHaveLength(1)
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    // Resolve the pre-save reload before the save settles so loadSeq invalidation must discard it.
    loads[1]?.resolve(DEFAULT_POLICY_PREFERENCES)
    await flushPromises()
    flush()
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    const disabledPrefs = { ...DEFAULT_POLICY_PREFERENCES, sandboxStrictHomeReads: false }
    saves[0]?.resolve(disabledPrefs)
    await vi.waitFor(() => expect(loads).toHaveLength(3))

    loads[2]?.resolve(disabledPrefs)
    await flushPromises()
    flush()
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    // With no load in flight after loads[2] settled, a failed save restores false without spawning a reload.
    fireEvent.click(toggle)
    saves[1]?.reject(new Error('save failed'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('save failed'))
    await flushPromises()
    flush()
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(loads).toHaveLength(3)
  })

  it('defers reload events received while a save is in flight until save settles', async () => {
    const { view, loads, saves, emitChanged } = setupPane()

    loads[0]?.resolve(DEFAULT_POLICY_PREFERENCES)
    const toggle = await view.findByRole('switch', {
      name: /Restrict agent reads from personal folders/i,
    })

    fireEvent.click(toggle)
    expect(saves).toHaveLength(1)

    emitChanged()
    expect(loads).toHaveLength(1)

    const disabledPrefs = { ...DEFAULT_POLICY_PREFERENCES, sandboxStrictHomeReads: false }
    saves[0]?.resolve(disabledPrefs)
    await vi.waitFor(() => expect(loads).toHaveLength(2))

    // Return true (default) from the deferred reload to confirm it actually applies after settling.
    loads[1]?.resolve(DEFAULT_POLICY_PREFERENCES)
    await flushPromises()
    flush()
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  it('suppresses late errors and post-unmount reloads after disposal', async () => {
    const { view, loads, saves, onError, emitChanged } = setupPane()

    loads[0]?.resolve(DEFAULT_POLICY_PREFERENCES)
    const toggle = await view.findByRole('switch', {
      name: /Restrict agent reads from personal folders/i,
    })

    emitChanged()
    fireEvent.click(toggle)
    expect(loads).toHaveLength(2)
    expect(saves).toHaveLength(1)

    view.unmount()
    loads[1]?.reject(new Error('late load failure'))
    saves[0]?.resolve({ ...DEFAULT_POLICY_PREFERENCES, sandboxStrictHomeReads: true })
    await flushPromises()
    flush()

    expect(onError).not.toHaveBeenCalled()
    expect(loads).toHaveLength(2)
  })
})
