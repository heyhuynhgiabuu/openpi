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
      sandboxStrictHomeReads: false,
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
      sandboxStrictHomeReads: false,
    })
    expect(onChange).toHaveBeenCalledWith({
      preApplyReview: true,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: false,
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
      sandboxStrictHomeReads: false,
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
      sandboxStrictHomeReads: false,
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

  it('rolls back to the last confirmed value after back-to-back failed saves', async () => {
    const rejects: Array<(err: Error) => void> = []
    vi.stubGlobal('openpi', {
      setPref: vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejects.push(reject)
          })
      ),
    })
    const onError = vi.fn()
    const root = createRoot((d) => {
      const p = useBooleanPrefs({
        metas: POLICY_PREFERENCES,
        defaults: DEFAULT_POLICY_PREFERENCES,
        load: async () => DEFAULT_POLICY_PREFERENCES,
        markSaved: vi.fn(),
        onError,
      })
      return { p, dispose: d }
    })
    root.p.save('sandboxStrictHomeReads', true)
    root.p.save('sandboxStrictHomeReads', false)
    flush()
    expect(root.p.values().sandboxStrictHomeReads).toBe(false)
    rejects[0]?.(new Error('fail 1'))
    rejects[1]?.(new Error('fail 2'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2))
    flush()
    expect(root.p.values().sandboxStrictHomeReads).toBe(false)

    // Now test back-to-back identical writes (true -> true) while server still holds false:
    root.p.save('sandboxStrictHomeReads', true)
    root.p.save('sandboxStrictHomeReads', true)
    rejects[2]?.(new Error('fail 3'))
    rejects[3]?.(new Error('fail 4'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(4))
    flush()
    expect(root.p.values().sandboxStrictHomeReads).toBe(false)
    root.dispose()
  })

  it('guards lastConfirmed against out-of-order acks and syncs on setValues', async () => {
    const pending: Array<{ resolve: () => void; reject: (err: Error) => void }> = []
    vi.stubGlobal('openpi', {
      setPref: vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            pending.push({ resolve, reject })
          })
      ),
    })
    const markSaved = vi.fn()
    const onError = vi.fn()
    const root = createRoot((d) => {
      const p = useBooleanPrefs({
        metas: POLICY_PREFERENCES,
        defaults: DEFAULT_POLICY_PREFERENCES,
        load: async () => DEFAULT_POLICY_PREFERENCES,
        markSaved,
        onError,
      })
      return { p, dispose: d }
    })

    // #2 resolves false before late #1 resolves true; failed #3 must restore #2's false.
    root.p.save('sandboxStrictHomeReads', true)
    root.p.save('sandboxStrictHomeReads', false)
    pending[1]?.resolve()
    await Promise.resolve()
    pending[0]?.resolve()
    await Promise.resolve()
    root.p.save('sandboxStrictHomeReads', true)
    pending[2]?.reject(new Error('fail 3'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
    flush()
    expect(root.p.values().sandboxStrictHomeReads).toBe(false)

    // #1 succeeds true after #2 starts false; failed #2 restores #1's confirmed true.
    root.p.save('sandboxStrictHomeReads', true)
    root.p.save('sandboxStrictHomeReads', false)
    pending[3]?.resolve()
    await Promise.resolve()
    pending[4]?.reject(new Error('fail 2'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2))
    flush()
    expect(root.p.values().sandboxStrictHomeReads).toBe(true)

    // #1 fails while #2 succeeds false: reject #1 first so #2's guard must keep UI false.
    root.p.save('sandboxStrictHomeReads', true)
    root.p.save('sandboxStrictHomeReads', false)
    pending[5]?.reject(new Error('fail 1'))
    await Promise.resolve()
    pending[6]?.resolve()
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(3))
    flush()
    expect(root.p.values().sandboxStrictHomeReads).toBe(false)

    // setValues superseding an in-flight save prevents the stale ack from marking saved or clobbering lastConfirmed.
    const markSavedBefore = markSaved.mock.calls.length
    root.p.save('sandboxStrictHomeReads', true)
    root.p.setValues({ ...DEFAULT_POLICY_PREFERENCES, sandboxStrictHomeReads: false })
    pending[7]?.resolve()
    await Promise.resolve()
    expect(markSaved).toHaveBeenCalledTimes(markSavedBefore)
    root.p.save('sandboxStrictHomeReads', true)
    pending[8]?.reject(new Error('fail after superseded save'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(4))
    flush()
    expect(root.p.values().sandboxStrictHomeReads).toBe(false)

    // setValues updates lastConfirmed so a subsequent failed save restores the loaded value.
    root.p.setValues({ ...DEFAULT_POLICY_PREFERENCES, sandboxStrictHomeReads: true })
    root.p.save('sandboxStrictHomeReads', false)
    pending[9]?.reject(new Error('fail after load'))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(5))
    flush()
    expect(root.p.values().sandboxStrictHomeReads).toBe(true)
    root.dispose()
  })
})
