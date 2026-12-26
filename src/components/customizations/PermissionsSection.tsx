import { Check, ChevronDown, ChevronRight } from '@/lib/icons'
import { createSignal, For, onCleanup, onSettled, Show } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import {
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODE_LIST,
  permissionModeSchema,
  type AddPermissionRuleInput,
  type PermissionMode,
  type PermissionScope,
  type PermissionSettingsSnapshot,
} from '../../lib/permissionTypes'
import type { PolicyPreferenceKey, PolicyPreferences } from '../../lib/policyPreferences'
import { GondolinSecretsCard } from './GondolinSecretsCard'
import { PermissionsAdvancedList } from './PermissionsAdvancedList'
import { PermissionsPolicyToggles } from './PermissionsPolicyToggles'
import { PermissionsRulesDrawer, type PermissionSubView } from './PermissionsRulesDrawer'

interface PermissionsSectionProps {
  policyPrefs: PolicyPreferences
  savedKey: string | null
  highlighted?: boolean
  onSavePolicyPref: (key: PolicyPreferenceKey, value: boolean) => void
  onResetPolicyPref: (key: PolicyPreferenceKey) => void
  onError: (message: string) => void
}

const EMPTY_SNAPSHOT: PermissionSettingsSnapshot = {
  localMode: DEFAULT_PERMISSION_MODE,
  remoteMode: DEFAULT_PERMISSION_MODE,
  rules: [],
}

export function PermissionsSection(props: PermissionsSectionProps) {
  const [snapshot, setSnapshot] = createSignal<PermissionSettingsSnapshot>(EMPTY_SNAPSHOT)
  const [advancedOpen, setAdvancedOpen] = createSignal(false)
  const [subView, setSubView] = createSignal<PermissionSubView | null>(null)
  const [scopeTab, setScopeTab] = createSignal<PermissionScope>('local')
  const [savedScope, setSavedScope] = createSignal<PermissionScope | null>(null)
  const readOnly = () => runtimeCapabilities().isWebMode && !runtimeCapabilities().controlEnabled
  let savedTimer: ReturnType<typeof setTimeout> | undefined

  const refresh = () => {
    const api = window.openpi as Partial<typeof window.openpi> | undefined
    if (!api?.getPermissionSettings) return
    void api
      .getPermissionSettings()
      .then((snap) => {
        if (snap) setSnapshot(snap)
      })
      .catch((err) => props.onError(err instanceof Error ? err.message : String(err)))
  }

  onSettled(() => refresh())
  const unsub = (
    window.openpi as Partial<typeof window.openpi> | undefined
  )?.onPermissionsChanged?.(() => refresh())
  onCleanup(() => {
    if (savedTimer) clearTimeout(savedTimer)
    unsub?.()
  })

  const markSaved = (scope: PermissionScope) => {
    setSavedScope(scope)
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => setSavedScope(null), 1800)
  }

  const setDefaultMode = (scope: PermissionScope, mode: PermissionMode) => {
    setSnapshot((prev) =>
      scope === 'local' ? { ...prev, localMode: mode } : { ...prev, remoteMode: mode }
    )
    const api = window.openpi as Partial<typeof window.openpi> | undefined
    if (!api?.setDefaultPermissionMode) return
    void api
      .setDefaultPermissionMode(scope, mode)
      .then((next) => {
        setSnapshot(next)
        markSaved(scope)
      })
      .catch((err) => {
        props.onError(err instanceof Error ? err.message : String(err))
        refresh()
      })
  }

  const addRule = async (input: AddPermissionRuleInput): Promise<boolean> => {
    const api = window.openpi as Partial<typeof window.openpi> | undefined
    if (!api?.addPermissionRule) return false
    try {
      await api.addPermissionRule(input)
      refresh()
      return true
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err))
      return false
    }
  }

  const deleteRule = async (id: string): Promise<void> => {
    const api = window.openpi as Partial<typeof window.openpi> | undefined
    if (!api?.deletePermissionRule) return
    try {
      await api.deletePermissionRule(id)
      refresh()
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <section
      class={`osp-section${props.highlighted ? ' is-search-highlight' : ''}`}
      data-setting-section="permissions"
    >
      <h2 class="osp-section-head">Access &amp; Sandbox</h2>
      <div class="osp-card">
        <Show
          when={subView()}
          fallback={
            <>
              <div class="osp-row">
                <div class="osp-row-left">
                  <div class="osp-row-name">
                    This computer
                    <Show when={savedScope() === 'local'}>
                      <span class="osp-saved">
                        <Check size={10} /> saved
                      </span>
                    </Show>
                  </div>
                  <div class="osp-row-desc">
                    Default permission mode for local conversations (Strict, Scoped, or YOLO).
                  </div>
                </div>
                <div class="osp-row-right">
                  <select
                    class="osp-select"
                    aria-label="This computer permission mode"
                    disabled={readOnly()}
                    value={snapshot().localMode}
                    onChange={(e) => {
                      const parsed = permissionModeSchema.safeParse(e.currentTarget.value)
                      if (parsed.success) setDefaultMode('local', parsed.data)
                    }}
                  >
                    <For each={PERMISSION_MODE_LIST}>
                      {(item) => <option value={item.mode}>{item.label}</option>}
                    </For>
                  </select>
                </div>
              </div>

              <div class="osp-row">
                <div class="osp-row-left">
                  <div class="osp-row-name">
                    Remote
                    <Show when={savedScope() === 'remote'}>
                      <span class="osp-saved">
                        <Check size={10} /> saved
                      </span>
                    </Show>
                  </div>
                  <div class="osp-row-desc">
                    Default permission mode for SSH remote workspace conversations.
                  </div>
                </div>
                <div class="osp-row-right">
                  <select
                    class="osp-select"
                    aria-label="Remote permission mode"
                    disabled={readOnly()}
                    value={snapshot().remoteMode}
                    onChange={(e) => {
                      const parsed = permissionModeSchema.safeParse(e.currentTarget.value)
                      if (parsed.success) setDefaultMode('remote', parsed.data)
                    }}
                  >
                    <For each={PERMISSION_MODE_LIST}>
                      {(item) => <option value={item.mode}>{item.label}</option>}
                    </For>
                  </select>
                </div>
              </div>

              <Show when={snapshot().sandbox}>
                {(sandbox) => {
                  const isActive = () => sandbox().active
                  const isMicroVm = () => isActive() && sandbox().scope === 'microvm'
                  const isLinux = () => isActive() && sandbox().backend === 'linux-bwrap'
                  const isFsNet = () => isActive() && sandbox().scope === 'filesystem-network'
                  const badge = () =>
                    isMicroVm()
                      ? 'Micro-VM active'
                      : isLinux()
                        ? 'Linux FS active'
                        : isFsNet()
                          ? 'macOS FS + Net active'
                          : isActive()
                            ? 'macOS FS active'
                            : 'Inactive'
                  const desc = () =>
                    isLinux()
                      ? 'Local agent shell commands can only write in the workspace and temp dirs (bubblewrap); scanned workspace secrets, home credential paths, and .git are locked. Files outside the workspace remain read-only; network, user ! commands, and SSH remotes are not sandboxed.'
                      : isFsNet()
                        ? 'Local agent shell commands can only write in the workspace and temp dirs (secrets and .git locked), and outbound traffic is locked to the local egress proxy allowlist. User ! commands and SSH remotes are not sandboxed.'
                        : isActive()
                          ? 'Local agent shell commands can only write in the workspace and temp dirs; secrets and .git are locked. Network, user ! commands, and SSH remotes are not sandboxed.'
                          : (sandbox().reason ??
                            'Not available on this OS; policy checks still apply.')
                  return (
                    <div class="osp-row">
                      <div class="osp-row-left">
                        <div class="osp-row-name">Command sandbox</div>
                        <div class="osp-row-desc">{desc()}</div>
                      </div>
                      <div class="osp-row-right">
                        <span
                          class={`osp-perm-sandbox-badge${isActive() ? ' is-active' : ' is-inactive'}`}
                        >
                          {badge()}
                        </span>
                      </div>
                    </div>
                  )
                }}
              </Show>

              <GondolinSecretsCard disabled={readOnly()} onError={props.onError} />

              <PermissionsPolicyToggles
                policyPrefs={props.policyPrefs}
                savedKey={props.savedKey}
                disabled={readOnly()}
                onSavePolicyPref={props.onSavePolicyPref}
                onResetPolicyPref={props.onResetPolicyPref}
              />

              <div class={`osp-row${advancedOpen() ? '' : ' osp-row-last'}`}>
                <button
                  type="button"
                  class="osp-perm-adv-toggle"
                  aria-expanded={advancedOpen() ? 'true' : 'false'}
                  onClick={() => setAdvancedOpen((v) => !v)}
                >
                  <span>Advanced</span>
                  <Show when={advancedOpen()} fallback={<ChevronRight size={12} />}>
                    <ChevronDown size={12} />
                  </Show>
                </button>
              </div>

              <Show when={advancedOpen()}>
                <PermissionsAdvancedList rules={snapshot().rules} onOpen={setSubView} />
              </Show>
            </>
          }
        >
          {(activeView) => (
            <PermissionsRulesDrawer
              view={activeView()}
              scope={scopeTab()}
              rules={snapshot().rules}
              sandbox={snapshot().sandbox}
              disabled={readOnly()}
              onScopeChange={setScopeTab}
              onBack={() => setSubView(null)}
              onAddRule={addRule}
              onDeleteRule={deleteRule}
            />
          )}
        </Show>
      </div>
    </section>
  )
}
