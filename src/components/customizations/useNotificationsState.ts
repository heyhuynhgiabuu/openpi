import { createSignal, onCleanup, onSettled } from 'solid-js'
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  loadNotificationPreferences,
  NOTIFICATION_PREFERENCES,
  type NotificationPreferenceKey,
} from '../../lib/notificationPreferences'
import {
  DEFAULT_SOUND_PREFERENCES,
  loadSoundPreferences,
  SOUND_PREFERENCES,
  type SoundEffectId,
  type SoundPreferenceKey,
  type SoundPreferences,
} from '../../lib/soundPreferences'
import { useBooleanPrefs } from './useBooleanPrefs'

type SavedKey = NotificationPreferenceKey | SoundPreferenceKey

export function useNotificationsState(options: {
  onError: (message: string) => void
  onSoundMenuChange?: (open: boolean) => void
}) {
  const [soundPrefs, setSoundPrefs] = createSignal<SoundPreferences>({
    ...DEFAULT_SOUND_PREFERENCES,
  })
  const [openSoundMenu, setOpenSoundMenuSignal] = createSignal<SoundPreferenceKey | null>(null)
  const [savedKey, setSavedKey] = createSignal<SavedKey | null>(null)
  const [loading, setLoading] = createSignal(true)
  let savedTimer: ReturnType<typeof setTimeout> | undefined

  const setOpenSoundMenu = (next: SoundPreferenceKey | null) => {
    setOpenSoundMenuSignal(next)
    options.onSoundMenuChange?.(next !== null)
  }

  const closeSoundMenu = () => setOpenSoundMenu(null)

  const markSaved = (key: SavedKey) => {
    setSavedKey(key)
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => setSavedKey(null), 1800)
  }

  const notification = useBooleanPrefs({
    metas: NOTIFICATION_PREFERENCES,
    defaults: DEFAULT_NOTIFICATION_PREFERENCES,
    load: loadNotificationPreferences,
    markSaved,
    onError: options.onError,
  })

  const handleOutsideMouseDown = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null
    if (target?.closest('.osp-sound-picker')) return
    if (openSoundMenu() !== null) closeSoundMenu()
  }

  document.addEventListener('mousedown', handleOutsideMouseDown)

  onSettled(() => {
    void Promise.all([notification.load(), loadSoundPreferences().then(setSoundPrefs)])
      .catch((err) => options.onError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false))
  })

  onCleanup(() => {
    if (savedTimer) clearTimeout(savedTimer)
    document.removeEventListener('mousedown', handleOutsideMouseDown)
    options.onSoundMenuChange?.(false)
  })

  const saveSoundValue = (key: SoundPreferenceKey, value: SoundEffectId) => {
    const meta = SOUND_PREFERENCES.find((item) => item.key === key)
    if (!meta) return
    setSoundPrefs((prev) => ({ ...prev, [key]: value }))
    void window.openpi
      .setPref(meta.storageKey, value)
      .then(() => markSaved(key))
      .catch((err) => options.onError(err instanceof Error ? err.message : String(err)))
  }

  const resetSoundValue = (key: SoundPreferenceKey) => {
    const meta = SOUND_PREFERENCES.find((item) => item.key === key)
    if (!meta) return
    saveSoundValue(key, meta.defaultValue)
  }

  const previewSound = (sound: SoundEffectId) => {
    if (sound === 'none') return
    void window.openpi.playSoundEffect(sound).catch(() => undefined)
  }

  return {
    notificationPrefs: notification.values,
    soundPrefs,
    openSoundMenu,
    setOpenSoundMenu,
    closeSoundMenu,
    savedKey,
    loading,
    saveNotificationValue: notification.save,
    resetNotificationValue: notification.reset,
    saveSoundValue,
    resetSoundValue,
    previewSound,
  }
}
