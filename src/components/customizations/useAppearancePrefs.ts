import { createMemo, createSignal, onSettled } from 'solid-js'
import {
  type AppearancePreferences,
  applyAppearancePreferences,
  DEFAULT_APPEARANCE_PREFERENCES,
  loadAppearancePreferences,
  saveAppearancePreferences,
} from '../../lib/appearancePreferences'

interface UseAppearancePrefsConfig {
  onError: (message: string) => void
  markSaved: (key: string) => void
}

export function useAppearancePrefs(config: UseAppearancePrefsConfig) {
  const [appearance, setAppearance] = createSignal<AppearancePreferences>({
    ...DEFAULT_APPEARANCE_PREFERENCES,
  })
  let loadSeq = 0

  onSettled(() => {
    const seq = ++loadSeq
    void loadAppearancePreferences()
      .then((loaded) => {
        if (seq !== loadSeq) return
        setAppearance(loaded)
        applyAppearancePreferences(loaded)
      })
      .catch((err) => config.onError(err instanceof Error ? err.message : String(err)))
  })

  const savePatch = (patch: Partial<AppearancePreferences>, savedId: string): Promise<void> => {
    loadSeq += 1
    return saveAppearancePreferences(patch)
      .then((next) => {
        setAppearance(next)
        config.markSaved(savedId)
      })
      .catch((err) => config.onError(err instanceof Error ? err.message : String(err)))
  }

  const saveAppearance = <K extends keyof AppearancePreferences>(
    key: K,
    value: AppearancePreferences[K]
  ) => {
    savePatch({ [key]: value } as Partial<AppearancePreferences>, key)
  }

  const resetAppearance = (key: keyof AppearancePreferences) => {
    saveAppearance(key, DEFAULT_APPEARANCE_PREFERENCES[key])
  }

  const activePalette = createMemo(() => ({
    darkBg: appearance().darkBg,
    darkFg: appearance().darkFg,
    darkAccent: appearance().darkAccent,
    lightBg: appearance().lightBg,
    lightFg: appearance().lightFg,
    lightAccent: appearance().lightAccent,
  }))

  return {
    appearance,
    activePalette,
    saveAppearance,
    savePatch,
    resetAppearance,
  }
}
