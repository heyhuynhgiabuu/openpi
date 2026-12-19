import { createSignal, onCleanup, onSettled } from 'solid-js'
import {
  DEFAULT_DISPLAY_PREFERENCES,
  DISPLAY_PREFERENCES,
  DISPLAY_PREFERENCES_CHANGED_EVENT,
  type DisplayPreferenceKey,
  type DisplayPreferences,
  loadDisplayPreferences,
} from '../../lib/displayPreferences'
import type { PiUpdateCheckResult } from '../../lib/ipc'
import {
  DEFAULT_UPDATE_PREFERENCES,
  loadUpdatePreferences,
  UPDATE_PREFERENCES,
  type UpdatePreferenceKey,
  type UpdatePreferences,
} from '../../lib/updatePreferences'
import { useBooleanPrefs } from './useBooleanPrefs'

type SavedKey =
  | DisplayPreferenceKey
  | UpdatePreferenceKey
  | 'diagnostics'
  | 'checkPiUpdate'
  | 'installPiUpdate'

export function useGeneralUpdatesState(onError: (message: string) => void) {
  const [updatePrefs, setUpdatePrefs] = createSignal<UpdatePreferences>({
    ...DEFAULT_UPDATE_PREFERENCES,
  })
  const [updateStatus, setUpdateStatus] = createSignal<PiUpdateCheckResult | null>(null)
  const [checkingUpdates, setCheckingUpdates] = createSignal(false)
  const [installingUpdate, setInstallingUpdate] = createSignal(false)
  const [installOutput, setInstallOutput] = createSignal<string | null>(null)
  const [diagnosticsOutput, setDiagnosticsOutput] = createSignal<string | null>(null)
  const [copyingDiagnostics, setCopyingDiagnostics] = createSignal(false)
  const [savedKey, setSavedKey] = createSignal<SavedKey | null>(null)
  const [loading, setLoading] = createSignal(true)
  let savedTimer: ReturnType<typeof setTimeout> | undefined

  const markSaved = (key: SavedKey) => {
    setSavedKey(key)
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => setSavedKey(null), 1800)
  }

  const announceDisplayChange = (next: DisplayPreferences) => {
    window.dispatchEvent(new CustomEvent(DISPLAY_PREFERENCES_CHANGED_EVENT, { detail: next }))
  }

  const display = useBooleanPrefs({
    metas: DISPLAY_PREFERENCES,
    defaults: DEFAULT_DISPLAY_PREFERENCES,
    load: loadDisplayPreferences,
    markSaved,
    onError,
    onChange: announceDisplayChange,
  })

  onSettled(() => {
    void Promise.all([display.load(), loadUpdatePreferences().then(setUpdatePrefs)])
      .catch((err) => onError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false))
  })

  onCleanup(() => {
    if (savedTimer) clearTimeout(savedTimer)
  })

  const saveUpdateValue = (key: UpdatePreferenceKey, value: boolean) => {
    const meta = UPDATE_PREFERENCES.find((item) => item.key === key)
    if (!meta) return
    setUpdatePrefs((prev) => ({ ...prev, [key]: value }))
    void window.openpi
      .setPref(meta.storageKey, String(value))
      .then(() => markSaved(key))
      .catch((err) => onError(err instanceof Error ? err.message : String(err)))
  }

  const resetUpdateValue = (key: UpdatePreferenceKey) => {
    const meta = UPDATE_PREFERENCES.find((item) => item.key === key)
    if (!meta) return
    saveUpdateValue(key, meta.defaultValue)
  }

  const openLatestReleaseNotes = () => {
    const version = updateStatus()?.latestVersion
    void window.openpi.openExternal(
      version
        ? `https://github.com/earendil-works/pi/releases/tag/v${version}`
        : 'https://github.com/earendil-works/pi/releases'
    )
  }

  const checkForUpdates = () => {
    setCheckingUpdates(true)
    setInstallOutput(null)
    void window.openpi
      .checkPiUpdate()
      .then((result) => {
        setUpdateStatus(result)
        markSaved('checkPiUpdate')
      })
      .catch((err) => onError(err instanceof Error ? err.message : String(err)))
      .finally(() => setCheckingUpdates(false))
  }

  const installUpdate = () => {
    setInstallingUpdate(true)
    setInstallOutput(null)
    const target = updateStatus()?.latestVersion
    if (!target) {
      setInstallOutput('No update available. Click "Check for updates" first.')
      setInstallingUpdate(false)
      return
    }
    void window.openpi
      .installPiUpdate(target)
      .then((result) => {
        setInstallOutput(
          result.message ??
            result.output ??
            (result.ok ? 'Update command completed.' : 'Update command failed.')
        )
        markSaved('installPiUpdate')
        if (result.ok) {
          if (updatePrefs().showReleaseNotesAfterUpdate) openLatestReleaseNotes()
          void window.openpi
            .checkPiUpdate()
            .then(setUpdateStatus)
            .catch(() => undefined)
        }
      })
      .catch((err) => onError(err instanceof Error ? err.message : String(err)))
      .finally(() => setInstallingUpdate(false))
  }

  const copyDiagnostics = () => {
    setCopyingDiagnostics(true)
    setDiagnosticsOutput(null)
    void window.openpi
      .getDiagnosticsBundle()
      .then(async (bundle) => {
        await navigator.clipboard.writeText(JSON.stringify(bundle, null, 2))
        setDiagnosticsOutput(
          'Diagnostics bundle copied to clipboard. Secrets and sensitive paths were redacted in Electron main.'
        )
        markSaved('diagnostics')
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err)
        setDiagnosticsOutput(message)
        onError(message)
      })
      .finally(() => setCopyingDiagnostics(false))
  }

  return {
    prefs: display.values,
    updatePrefs,
    updateStatus,
    checkingUpdates,
    installingUpdate,
    installOutput,
    diagnosticsOutput,
    copyingDiagnostics,
    savedKey,
    loading,
    saveValue: display.save,
    resetValue: display.reset,
    saveUpdateValue,
    resetUpdateValue,
    checkForUpdates,
    installUpdate,
    copyDiagnostics,
  }
}
