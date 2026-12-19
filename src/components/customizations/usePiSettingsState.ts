import { createSignal, onCleanup } from 'solid-js'
import type { ModelInfo, PiSettings, SettingsResult, SubagentPresetInfo } from '../../lib/ipc'
import {
  applySettingValue,
  clearSubagentPresetModel,
  deleteNestedValue,
  getNestedValue,
  hasNestedKey,
  setSubagentPresetModel,
  type SettingField,
} from './settingsHelpers'

export type PiSettingsScope = 'global' | 'project'

interface UsePiSettingsStateOptions {
  cwd: () => string | null
  onError: (message: string) => void
}

interface PendingSaveJob {
  timer: ReturnType<typeof setTimeout>
  key: string
  next: PiSettings
  targetScope: PiSettingsScope
  targetCwd: string | null
}

/**
 * Shared Pi `settings.json` state across `ModelsPane` and `RuntimePane`.
 * Tracks `loadedScope` and `inFlightSave` so scope switches never render or
 * write old-scope values into the new scope, and theme applies wait for any
 * active save before reading `global`.
 */
export function usePiSettingsState(options: UsePiSettingsStateOptions) {
  const [scope, setScopeSignal] = createSignal<PiSettingsScope>('global')
  const [loadedScope, setLoadedScope] = createSignal<PiSettingsScope | null>(null)
  const [loadedCwd, setLoadedCwd] = createSignal<string | null>(null)
  const [result, setResult] = createSignal<SettingsResult | null>(null)
  const [models, setModels] = createSignal<ModelInfo[]>([])
  const [presets, setPresets] = createSignal<SubagentPresetInfo[]>([])
  const [loading, setLoading] = createSignal(false)
  const [savedKey, setSavedKey] = createSignal<string | null>(null)
  const [local, setLocal] = createSignal<PiSettings>({})

  let reqId = 0
  let saveSeq = 0
  let scopeSwitchToken = 0
  let disposed = false
  let savedTimer: ReturnType<typeof setTimeout> | null = null
  let pendingSave: PendingSaveJob | null = null
  let inFlightSave: Promise<void> | null = null

  const executeSave = (
    key: string,
    next: PiSettings,
    targetScope: PiSettingsScope,
    targetCwd: string | null
  ): Promise<void> => {
    if (targetScope === 'project' && targetCwd !== options.cwd()) {
      return Promise.resolve()
    }
    const seq = ++saveSeq
    const reqAtStart = reqId
    const run = async (): Promise<void> => {
      try {
        await window.openpi.saveSettings(targetScope, next)
        if (disposed) return
        setSavedKey(key)
        if (savedTimer) clearTimeout(savedTimer)
        savedTimer = setTimeout(() => {
          if (!disposed) setSavedKey(null)
        }, 1800)
        const r = await window.openpi.getSettings()
        if (!disposed && seq === saveSeq && reqAtStart === reqId) {
          setResult(r)
        }
      } catch (err) {
        if (!disposed) {
          options.onError(err instanceof Error ? err.message : String(err))
        }
      }
    }
    const promise = run().finally(() => {
      if (inFlightSave === promise) inFlightSave = null
    })
    inFlightSave = promise
    return promise
  }

  const flushPendingSave = async (): Promise<void> => {
    while (inFlightSave || pendingSave) {
      if (inFlightSave) {
        await inFlightSave
        continue
      }
      if (!pendingSave) break
      const job = pendingSave
      clearTimeout(job.timer)
      pendingSave = null
      await executeSave(job.key, job.next, job.targetScope, job.targetCwd)
    }
  }

  const load = async (targetScope: PiSettingsScope = scope()): Promise<void> => {
    const currentReq = ++reqId
    const targetCwd = options.cwd()
    if (!disposed) {
      setLoading(true)
      // Invalidate previous workspace/scope snapshots immediately while reloading.
      setLoadedScope(null)
      setLoadedCwd(null)
    }
    try {
      const [r, availModels, discoveredPresets] = await Promise.all([
        window.openpi.getSettings(),
        window.openpi.getModels().catch(() => [] as ModelInfo[]),
        window.openpi.listSubagentPresets?.().catch(() => [] as SubagentPresetInfo[]) ??
          Promise.resolve([] as SubagentPresetInfo[]),
      ])
      if (disposed || currentReq !== reqId || targetCwd !== options.cwd()) return
      setResult(r)
      setModels(availModels)
      setPresets(discoveredPresets)
      setLocal(targetScope === 'global' ? { ...r.global } : { ...r.project })
      setLoadedScope(targetScope)
      setLoadedCwd(targetCwd)
    } catch (err) {
      if (disposed || currentReq !== reqId || targetCwd !== options.cwd()) return
      options.onError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!disposed && currentReq === reqId) setLoading(false)
    }
  }

  const setScope = (nextScope: PiSettingsScope) => {
    if (nextScope === 'project' && !options.cwd()) return
    if (nextScope === scope()) return
    const token = ++scopeSwitchToken
    reqId += 1
    setScopeSignal(nextScope)
    setLoadedScope(null)
    setLoadedCwd(null)
    void flushPendingSave().finally(() => {
      if (disposed || token !== scopeSwitchToken) return
      void load(nextScope)
    })
  }

  const scheduleSave = (key: string, next: PiSettings, targetScope: PiSettingsScope) => {
    if (pendingSave) clearTimeout(pendingSave.timer)
    const targetCwd = options.cwd()
    const timer = setTimeout(() => {
      const job = pendingSave
      pendingSave = null
      if (job) void executeSave(job.key, job.next, job.targetScope, job.targetCwd)
    }, 400)
    pendingSave = { timer, key, next, targetScope, targetCwd }
  }

  const isScopeReady = () =>
    loadedScope() === scope() && (scope() === 'global' || loadedCwd() === options.cwd())
  const canMutateActiveScope = isScopeReady

  const setValue = (key: string, value: unknown) => {
    if (!canMutateActiveScope()) return
    reqId += 1
    const targetScope = scope()
    setLocal((prev) => {
      const next = applySettingValue(prev, key, value)
      scheduleSave(key, next, targetScope)
      return next
    })
  }

  const clearValue = (key: string) => {
    if (!canMutateActiveScope()) return
    reqId += 1
    const targetScope = scope()
    setLocal((prev) => {
      const next = deleteNestedValue(prev, key)
      scheduleSave(key, next, targetScope)
      return next
    })
  }

  const updateMultiple = (key: string, updater: (prev: PiSettings) => PiSettings) => {
    if (!canMutateActiveScope()) return
    reqId += 1
    const targetScope = scope()
    setLocal((prev) => {
      const next = updater(prev)
      scheduleSave(key, next, targetScope)
      return next
    })
  }

  const setPresetModel = (presetKey: string, value: unknown) =>
    updateMultiple(`preset:${presetKey}`, (prev) => setSubagentPresetModel(prev, presetKey, value))

  const clearPresetModel = (presetKey: string) =>
    updateMultiple(`preset:${presetKey}`, (prev) => clearSubagentPresetModel(prev, presetKey))

  const effective = () => result()?.effective ?? {}
  const globalSettings = () => (result()?.global ?? {}) as PiSettings

  const resolve = (field: SettingField): { value: unknown; isExplicit: boolean } => {
    const explicit = hasNestedKey(local(), field.key)
    if (scope() === 'global') {
      return {
        value: explicit ? getNestedValue(local(), field.key) : field.default,
        isExplicit: explicit,
      }
    }
    const effVal = getNestedValue(effective() as PiSettings, field.key)
    return {
      value: explicit
        ? getNestedValue(local(), field.key)
        : effVal !== undefined
          ? effVal
          : field.default,
      isExplicit: explicit,
    }
  }

  const pathLabel = () =>
    scope() === 'global'
      ? (result()?.globalPath ?? '~/.pi/agent/settings.json')
      : (result()?.projectPath ?? '.pi/settings.json')

  onCleanup(() => {
    disposed = true
    if (savedTimer) clearTimeout(savedTimer)
    if (pendingSave) {
      const job = pendingSave
      clearTimeout(job.timer)
      pendingSave = null
      void executeSave(job.key, job.next, job.targetScope, job.targetCwd)
    }
  })

  return {
    scope,
    loadedScope,
    isScopeReady,
    setScope,
    result,
    models,
    presets,
    local,
    loading,
    savedKey,
    pathLabel,
    effective,
    globalSettings,
    resolve,
    setValue,
    clearValue,
    updateMultiple,
    setPresetModel,
    clearPresetModel,
    load,
    flushPendingSave,
  }
}

export type PiSettingsState = ReturnType<typeof usePiSettingsState>
