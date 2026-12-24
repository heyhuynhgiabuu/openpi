import { createSignal, onCleanup, onSettled, Show } from 'solid-js'
import {
  DEFAULT_POLICY_PREFERENCES,
  loadPolicyPreferences,
  POLICY_PREFERENCES,
  type PolicyPreferenceKey,
} from '../../lib/policyPreferences'
import { PermissionsSection } from './PermissionsSection'
import { SettingsPageHeader } from './SettingsPageHeader'
import { useBooleanPrefs } from './useBooleanPrefs'

interface PermissionsPaneProps {
  highlightedSectionId: string | null
  onError: (message: string) => void
}

export function PermissionsPane(props: PermissionsPaneProps) {
  const [savedKey, setSavedKey] = createSignal<PolicyPreferenceKey | null>(null)
  const [loading, setLoading] = createSignal(true)
  let savedTimer: ReturnType<typeof setTimeout> | undefined
  let inFlightSaves = 0
  let pendingReload = false
  let loadSeq = 0

  const markSaved = (key: PolicyPreferenceKey) => {
    setSavedKey(key)
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => setSavedKey(null), 1800)
  }

  const policy = useBooleanPrefs({
    metas: POLICY_PREFERENCES,
    defaults: DEFAULT_POLICY_PREFERENCES,
    load: loadPolicyPreferences,
    persist: async (key, value) => {
      inFlightSaves += 1
      try {
        if (typeof window.openpi.setPolicyPreference === 'function') {
          await window.openpi.setPolicyPreference(key, value)
        } else {
          const meta = POLICY_PREFERENCES.find((item) => item.key === key)
          if (meta) await window.openpi.setPref(meta.storageKey, String(value))
        }
      } finally {
        inFlightSaves -= 1
        if (inFlightSaves === 0 && pendingReload) {
          pendingReload = false
          refreshPolicy()
        }
      }
    },
    markSaved,
    onError: props.onError,
  })

  const loadPolicy = () => {
    if (inFlightSaves > 0) {
      pendingReload = true
      return
    }
    const seq = ++loadSeq
    void loadPolicyPreferences()
      .then((next) => {
        if (seq !== loadSeq) return
        if (inFlightSaves > 0) {
          pendingReload = true
          return
        }
        policy.setValues(next)
      })
      .catch((err) => {
        if (seq === loadSeq) props.onError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (seq === loadSeq) setLoading(false)
      })
  }

  const refreshPolicy = () => loadPolicy()

  const unsub = (
    window.openpi as Partial<typeof window.openpi> | undefined
  )?.onPermissionsChanged?.(() => refreshPolicy())

  onSettled(() => loadPolicy())

  onCleanup(() => {
    if (savedTimer) clearTimeout(savedTimer)
    unsub?.()
  })

  return (
    <div class="osp-root">
      <SettingsPageHeader
        title="Permissions"
        subtitle="Control what the agent can access and run without asking for approval."
      />

      <Show when={!loading()} fallback={<div class="osp-loading">Loading…</div>}>
        <PermissionsSection
          policyPrefs={policy.values()}
          savedKey={savedKey()}
          highlighted={props.highlightedSectionId === 'permissions'}
          onSavePolicyPref={policy.save}
          onResetPolicyPref={policy.reset}
          onError={props.onError}
        />
      </Show>

      <div class="osp-footer">
        Hard secret, <code>.git</code>, and <code>userData</code> invariants remain locked even in
        YOLO mode.
      </div>
    </div>
  )
}
