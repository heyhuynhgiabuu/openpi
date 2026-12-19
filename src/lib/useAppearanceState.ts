import { type Accessor, createSignal, onCleanup } from 'solid-js'
import {
  APPEARANCE_PREFERENCES_CHANGED_EVENT,
  type AppearancePreferences,
  DEFAULT_APPEARANCE_PREFERENCES,
} from './appearanceTypes'

const [sharedAppearance, setSharedAppearance] = createSignal<AppearancePreferences>({
  ...DEFAULT_APPEARANCE_PREFERENCES,
})

let subscriberCount = 0
let stopListener: (() => void) | null = null

export function getAppearanceState(): AppearancePreferences {
  return sharedAppearance()
}

export function setAppearanceState(next: AppearancePreferences): void {
  setSharedAppearance(next)
}

function startListener(): void {
  if (typeof window === 'undefined') return
  const onChanged = (event: Event) => {
    const detail = (event as CustomEvent<AppearancePreferences | undefined>).detail
    if (detail) setSharedAppearance(detail)
  }
  window.addEventListener(APPEARANCE_PREFERENCES_CHANGED_EVENT, onChanged)
  stopListener = () => {
    window.removeEventListener(APPEARANCE_PREFERENCES_CHANGED_EVENT, onChanged)
    stopListener = null
  }
}

/**
 * Shared reactive SolidJS accessor synced via a single ref-counted window event
 * listener so consumers (TurnWorklog, ComposerToolbar, TerminalPane) stay live
 * without prop-drilling through intermediate layout shells.
 */
export function useAppearanceState(): Accessor<AppearancePreferences> {
  if (subscriberCount === 0) {
    startListener()
  }
  subscriberCount += 1
  onCleanup(() => {
    subscriberCount = Math.max(0, subscriberCount - 1)
    if (subscriberCount === 0) {
      stopListener?.()
    }
  })
  return sharedAppearance
}
