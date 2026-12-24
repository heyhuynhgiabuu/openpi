import { createSignal } from 'solid-js'

export interface BooleanPrefMeta<Key extends string> {
  key: Key
  storageKey: string
  defaultValue: boolean
}

interface UseBooleanPrefsOptions<Key extends string> {
  metas: readonly BooleanPrefMeta<Key>[]
  defaults: Record<Key, boolean>
  load: () => Promise<Record<Key, boolean>>
  persist?: (key: Key, value: boolean) => Promise<void>
  markSaved: (key: Key) => void
  onError: (message: string) => void
  /** Called with the next values after a local change, for broadcasters. */
  onChange?: (values: Record<Key, boolean>) => void
}

/**
 * State, save, and reset for a family of boolean preferences stored one key per
 * value. Every family behaves the same way, so they share this instead of
 * repeating the same load/save/reset trio.
 */
export function useBooleanPrefs<Key extends string>(options: UseBooleanPrefsOptions<Key>) {
  const [values, setValues] = createSignal<Record<Key, boolean>>(() => ({ ...options.defaults }))
  let lastConfirmed: Record<Key, boolean> = { ...options.defaults }
  const saveSeqByKey = new Map<Key, number>()
  const lastConfirmedSeqByKey = new Map<Key, number>()
  const rolledBackSeqByKey = new Map<Key, number>()

  const applyLoaded = (next: Record<Key, boolean>) => {
    lastConfirmed = { ...next }
    for (const meta of options.metas) {
      lastConfirmedSeqByKey.set(meta.key, saveSeqByKey.get(meta.key) ?? 0)
      rolledBackSeqByKey.delete(meta.key)
    }
    setValues(() => next)
  }

  const save = (key: Key, value: boolean) => {
    const meta = options.metas.find((item) => item.key === key)
    if (!meta) return

    const seq = (saveSeqByKey.get(key) ?? 0) + 1
    saveSeqByKey.set(key, seq)

    setValues((prev) => {
      const next = { ...prev, [key]: value }
      options.onChange?.(next)
      return next
    })

    const write = options.persist
      ? options.persist(key, value)
      : window.openpi.setPref(meta.storageKey, String(value))

    void write
      .then(() => {
        if (seq > (lastConfirmedSeqByKey.get(key) ?? 0)) {
          lastConfirmedSeqByKey.set(key, seq)
          lastConfirmed = { ...lastConfirmed, [key]: value }
          if (saveSeqByKey.get(key) === seq) {
            options.markSaved(key)
          } else if (rolledBackSeqByKey.get(key) === saveSeqByKey.get(key)) {
            setValues((prev) => {
              const next = { ...prev, [key]: value }
              options.onChange?.(next)
              return next
            })
          }
        }
      })
      .catch((err) => {
        if (saveSeqByKey.get(key) === seq) {
          rolledBackSeqByKey.set(key, seq)
          const restored = lastConfirmed[key]
          setValues((prev) => {
            const next = { ...prev, [key]: restored }
            options.onChange?.(next)
            return next
          })
        }
        options.onError(err instanceof Error ? err.message : String(err))
      })
  }

  const reset = (key: Key) => {
    const meta = options.metas.find((item) => item.key === key)
    if (!meta) return
    save(key, meta.defaultValue)
  }

  return {
    values,
    setValues: applyLoaded,
    load: () => options.load().then(applyLoaded),
    save,
    reset,
  }
}
