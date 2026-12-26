import { createRoot, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useBooleanPrefs } from '../src/components/customizations/useBooleanPrefs'
import { POLICY_PREFERENCES, DEFAULT_POLICY_PREFERENCES } from '../src/lib/policyPreferences'

function stubPrefs(options: { fail?: boolean } = {}) {
  const writes: Array<[string, string]> = []
  vi.stubGlobal('openpi', {
    setPref: (key: string, value: string) => {
      writes.push([key, value])
      return options.fail ? Promise.reject(new Error('disk full')) : Promise.resolve()
    },
  })
  return writes
}

function setup(options: { load?: boolean; fail?: boolean } = {}) {
  const writes = stubPrefs(options)
  const markSaved = vi.fn()
  const onError = vi.fn()
  const onChange = vi.fn()

  const root = createRoot((dispose) => {
    const prefs = useBooleanPrefs({
      metas: POLICY_PREFERENCES,
      defaults: DEFAULT_POLICY_PREFERENCES,
      load: async () => ({
        preApplyReview: options.load ?? false,
        sandboxNetworkEgress: false,
        sandboxStrictHomeReads: false,
      }),
      markSaved,
      onError,
      onChange,
    })
    return { prefs, dispose }
  })

  return { ...root, writes, markSaved, onError, onChange }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useBooleanPrefs', () => {
  it('starts at the defaults', () => {
    const { prefs, dispose } = setup()
    expect(prefs.values()).toEqual({
      preApplyReview: false,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: true,
    })
    dispose()
  })

  it('stores a change under the preference key and marks it saved', async () => {
    const { prefs, writes, markSaved, onChange, dispose } = setup()

    prefs.save('preApplyReview', true)
    flush()

    expect(prefs.values()).toEqual({
      preApplyReview: true,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: true,
    })
    expect(onChange).toHaveBeenCalledWith({
      preApplyReview: true,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: true,
    })
    await vi.waitFor(() => expect(writes).toEqual([['policy.pre_apply_review', 'true']]))
    await vi.waitFor(() => expect(markSaved).toHaveBeenCalledWith('preApplyReview'))
    dispose()
  })

  it('resets to the default value', async () => {
    const { prefs, writes, dispose } = setup()

    prefs.save('preApplyReview', true)
    prefs.reset('preApplyReview')
    flush()

    expect(prefs.values()).toEqual({
      preApplyReview: false,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: true,
    })
    await vi.waitFor(() => expect(writes.at(-1)).toEqual(['policy.pre_apply_review', 'false']))
    dispose()
  })

  it('applies loaded values', async () => {
    const { prefs, dispose } = setup({ load: true })

    await prefs.load()
    flush()

    expect(prefs.values()).toEqual({
      preApplyReview: true,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: false,
    })
    dispose()
  })

  it('reports a failed write, rolls back optimistic value, and supports custom persist', async () => {
    const { prefs, onError, markSaved, onChange, dispose } = setup({ fail: true })

    prefs.save('preApplyReview', true)

    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('disk full'))
    flush()
    expect(markSaved).not.toHaveBeenCalled()
    expect(prefs.values().preApplyReview).toBe(false)
    expect(onChange).toHaveBeenLastCalledWith({
      preApplyReview: false,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: true,
    })
    dispose()

    const customPersist = vi.fn(async () => undefined)
    const root = createRoot((d) => {
      const p = useBooleanPrefs({
        metas: POLICY_PREFERENCES,
        defaults: DEFAULT_POLICY_PREFERENCES,
        load: async () => DEFAULT_POLICY_PREFERENCES,
        persist: customPersist,
        markSaved: vi.fn(),
        onError: vi.fn(),
      })
      return { p, dispose: d }
    })
    root.p.save('sandboxStrictHomeReads', true)
    await vi.waitFor(() =>
      expect(customPersist).toHaveBeenCalledWith('sandboxStrictHomeReads', true)
    )
    root.dispose()
  })

  function setupPending() {
    const pending: Array<{ resolve: () => void; reject: (err: Error) => void }> = []
    vi.stubGlobal('openpi', {
      setPref: vi.fn(
        () => new Promise<void>((resolve, reject) => void pending.push({ resolve, reject }))
      ),
    })
    const markSaved = vi.fn()
    const onError = vi.fn()
    const onChange = vi.fn()
    const baseDefaults = { ...DEFAULT_POLICY_PREFERENCES, sandboxStrictHomeReads: false }
    const root = createRoot((d) => {
      const p = useBooleanPrefs({
        metas: POLICY_PREFERENCES,
        defaults: baseDefaults,
        load: async () => baseDefaults,
        markSaved,
        onError,
        onChange,
      })
      return { p, dispose: d }
    })
    return { ...root, pending, markSaved, onError, onChange }
  }

  it('rolls back to the last confirmed value after back-to-back failed saves', async () => {
    const { p, dispose, pending, onError } = setupPending()
    p.save('sandboxStrictHomeReads', true)
    p.save('sandboxStrictHomeReads', false)
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(false)
    pending[0]?.reject(new Error('fail 1'))
    pending[1]?.reject(new Error('fail 2'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2))
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(false)

    // Now test back-to-back identical writes (true -> true) while server still holds false:
    p.save('sandboxStrictHomeReads', true)
    p.save('sandboxStrictHomeReads', true)
    pending[2]?.reject(new Error('fail 3'))
    pending[3]?.reject(new Error('fail 4'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(4))
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(false)
    dispose()
  })

  it('guards lastConfirmed against out-of-order acks and syncs on setValues', async () => {
    const { p, dispose, pending, markSaved, onError } = setupPending()

    // #2 resolves false before late #1 resolves true; failed #3 must restore #2's false.
    p.save('sandboxStrictHomeReads', true)
    p.save('sandboxStrictHomeReads', false)
    pending[1]?.resolve()
    await Promise.resolve()
    pending[0]?.resolve()
    await Promise.resolve()
    p.save('sandboxStrictHomeReads', true)
    pending[2]?.reject(new Error('fail 3'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(false)

    // #1 succeeds true after #2 starts false; failed #2 restores #1's confirmed true.
    p.save('sandboxStrictHomeReads', true)
    p.save('sandboxStrictHomeReads', false)
    pending[3]?.resolve()
    await Promise.resolve()
    pending[4]?.reject(new Error('fail 2'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2))
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(true)

    // #1 fails while #2 succeeds false: reject #1 first so #2's guard must keep UI false.
    p.save('sandboxStrictHomeReads', true)
    p.save('sandboxStrictHomeReads', false)
    pending[5]?.reject(new Error('fail 1'))
    await Promise.resolve()
    pending[6]?.resolve()
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(3))
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(false)

    // setValues superseding an in-flight save prevents the stale ack from marking saved or clobbering lastConfirmed.
    const markSavedBefore = markSaved.mock.calls.length
    p.save('sandboxStrictHomeReads', true)
    p.setValues({ ...DEFAULT_POLICY_PREFERENCES, sandboxStrictHomeReads: false })
    pending[7]?.resolve()
    await Promise.resolve()
    expect(markSaved).toHaveBeenCalledTimes(markSavedBefore)
    p.save('sandboxStrictHomeReads', true)
    pending[8]?.reject(new Error('fail after superseded save'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(4))
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(false)

    // setValues updates lastConfirmed so a subsequent failed save restores the loaded value.
    p.setValues({ ...DEFAULT_POLICY_PREFERENCES, sandboxStrictHomeReads: true })
    p.save('sandboxStrictHomeReads', false)
    pending[9]?.reject(new Error('fail after load'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(5))
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(true)
    dispose()
  })

  it('syncs visible value when older save succeeds after newer save failed', async () => {
    const { p, dispose, pending, markSaved, onError, onChange } = setupPending()

    // #2 fails first (restores false), then #1 succeeds true -> switch must converge to true.
    p.save('sandboxStrictHomeReads', true)
    p.save('sandboxStrictHomeReads', false)
    pending[1]?.reject(new Error('fail 2'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(false)
    pending[0]?.resolve()
    await new Promise<void>((r) => setTimeout(r, 0))
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(true)
    expect(onChange).toHaveBeenLastCalledWith({
      ...DEFAULT_POLICY_PREFERENCES,
      sandboxStrictHomeReads: true,
    })
    expect(markSaved).not.toHaveBeenCalled()

    // #1 succeeds false after #2 failed and #3 started -> #3 stays optimistic until it fails.
    p.save('sandboxStrictHomeReads', false)
    p.save('sandboxStrictHomeReads', true)
    pending[3]?.reject(new Error('fail 4'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2))
    p.save('sandboxStrictHomeReads', true)
    pending[2]?.resolve()
    await new Promise<void>((r) => setTimeout(r, 0))
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(true)
    pending[4]?.reject(new Error('fail 5'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(3))
    flush()
    expect(p.values().sandboxStrictHomeReads).toBe(false)
    dispose()
  })
})
