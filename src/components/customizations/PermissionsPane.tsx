import { createSignal, onCleanup, onSettled, Show } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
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

  const markSaved = (key: PolicyPreferenceKey) => {
    setSavedKey(key)
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => setSavedKey(null), 1800)
  }

  const policy = useBooleanPrefs({
    metas: POLICY_PREFERENCES,
    defaults: DEFAULT_POLICY_PREFERENCES,
    load: loadPolicyPreferences,
    markSaved,
    onError: props.onError,
  })

  onSettled(() => {
    if (runtimeCapabilities().isWebMode) {
      setLoading(false)
      return
    }
    void policy
      .load()
      .catch((err) => props.onError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false))
  })

  onCleanup(() => {
    if (savedTimer) clearTimeout(savedTimer)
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
