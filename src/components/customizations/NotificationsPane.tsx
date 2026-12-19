import { onCleanup, Show } from 'solid-js'
import { NOTIFICATION_PREFERENCES } from '../../lib/notificationPreferences'
import { BooleanPreferenceSection } from './BooleanPreferenceSection'
import { SettingsPageHeader } from './SettingsPageHeader'
import { SoundSection } from './SoundSection'
import { useNotificationsState } from './useNotificationsState'

interface NotificationsPaneProps {
  highlightedSectionId: string | null
  onSoundMenuChange: (open: boolean) => void
  registerSoundMenuCloser: (closer: (() => void) | null) => void
  onError: (message: string) => void
}

export function NotificationsPane(props: NotificationsPaneProps) {
  const state = useNotificationsState({
    onError: props.onError,
    onSoundMenuChange: props.onSoundMenuChange,
  })

  props.registerSoundMenuCloser(state.closeSoundMenu)
  onCleanup(() => props.registerSoundMenuCloser(null))

  return (
    <div class="osp-root">
      <SettingsPageHeader
        title="Notifications"
        subtitle="Manage system notifications and sound alerts."
      />

      <Show when={!state.loading()} fallback={<div class="osp-loading">Loading…</div>}>
        <BooleanPreferenceSection
          title="System notifications"
          sectionId="system-notifications"
          highlighted={props.highlightedSectionId === 'system-notifications'}
          items={NOTIFICATION_PREFERENCES}
          values={state.notificationPrefs()}
          savedKey={state.savedKey()}
          onSave={state.saveNotificationValue}
          onReset={state.resetNotificationValue}
        />

        <SoundSection
          soundPrefs={state.soundPrefs()}
          openSoundMenu={state.openSoundMenu()}
          savedKey={state.savedKey()}
          highlighted={props.highlightedSectionId === 'sounds'}
          onOpenSoundMenu={state.setOpenSoundMenu}
          onSave={state.saveSoundValue}
          onReset={state.resetSoundValue}
          onPreview={state.previewSound}
          onClose={state.closeSoundMenu}
        />
      </Show>

      <div class="osp-footer">
        Notification and sound alert preferences are stored locally in OpenPi.
      </div>
    </div>
  )
}
