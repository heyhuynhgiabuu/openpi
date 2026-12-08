import { Dialog } from '@kobalte/core/dialog'
import { createMemo, createSignal, createTrackedEffect, For, Show } from 'solid-js'
import type {
  CustomizationsInventory,
  CustomizationType,
  ModelInfo,
  SessionReady,
} from '../../lib/ipc'
import { ChangelogModal } from '../ChangelogModal'
import { Badge } from '../common/Badge'
import { CustomizationsRail, WorkspaceTrustBanner } from './CustomizationsChrome'
import { ExtensionsPane } from './ExtensionsPane'
import { GeneralPane } from './GeneralPane'
import { KeybindingsPane } from './KeybindingsPane'
import { PackagesPane } from './PackagesPane'
import { PromptsPane } from './PromptsPane'
import { SettingsPane } from './SettingsPane'
import { SkillsPane } from './SkillsPane'
import { ThemesPane } from './ThemesPane'

export type ActiveTab = CustomizationType | 'settings' | 'general' | 'keybindings'

type CustomizationsModalProps = {
  open: boolean
  appName: string
  appVersionLabel: string | null
  models: ModelInfo[]
  currentModel: SessionReady['model']
  onSelectModel: (model: ModelInfo) => void
  onClose: () => void
  onError: (message: string) => void
  cwd: string | null
  /** When the modal opens, switch to this tab. Defaults to whatever was active last. */
  initialTab?: ActiveTab
}

const VISUALLY_HIDDEN_STYLE = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: '0',
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  'white-space': 'nowrap',
  border: '0',
} as const

export function CustomizationsModal(props: CustomizationsModalProps) {
  const [inventory, setInventory] = createSignal<CustomizationsInventory | null>(null)
  const [activeType, setActiveType] = createSignal<ActiveTab>('extensions')
  const [loading, setLoading] = createSignal(false)
  const [changelogOpen, setChangelogOpen] = createSignal(false)

  // When the modal is (re-)opened with a specific initial tab, switch to it.
  // Used by slash commands like /settings to deep-link to a pane.
  createTrackedEffect(() => {
    if (props.open && props.initialTab) {
      setActiveType(props.initialTab)
    }
  })

  let contentEl: HTMLElement | undefined

  const loadInventory = async () => {
    setLoading(true)
    try {
      setInventory(await window.openpi.getCustomizations())
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  createTrackedEffect(() => {
    if (!props.open) return
    const timer = window.setTimeout(() => {
      void loadInventory()
    }, 0)
    return () => window.clearTimeout(timer)
  })

  // Reset scroll position when switching tabs so previous tab's scroll
  // offset does not carry over into the new tab.
  createTrackedEffect(() => {
    const tab = activeType()
    if (!props.open) return
    queueMicrotask(() => {
      if (activeType() !== tab) return
      contentEl?.scrollTo({ top: 0, left: 0 })
    })
  })

  const counts = createMemo(() => {
    const next: Record<CustomizationType, number> = {
      extensions: 0,
      skills: 0,
      prompts: 0,
      themes: 0,
      packages: 0,
    }
    for (const item of inventory()?.items ?? []) next[item.type] += 1
    return next
  })

  const activeItems = createMemo(() => {
    if (activeType() === 'settings' || activeType() === 'general' || activeType() === 'keybindings')
      return []
    return (inventory()?.items ?? []).filter((item) => item.type === activeType())
  })

  const projectExtensions = createMemo(() =>
    (inventory()?.items ?? []).filter(
      (item) => item.type === 'extensions' && item.scope === 'project'
    )
  )

  const themeItems = createMemo(() =>
    (inventory()?.items ?? []).filter((item) => item.type === 'themes')
  )

  const diagnostics = createMemo(() => inventory()?.diagnostics ?? [])

  const [pendingTrustConfirm, setPendingTrustConfirm] = createSignal(false)

  const trustWorkspace = async () => {
    if (!props.cwd) return
    // Show a confirmation dialog before enabling workspace trust so the user
    // sees all extensions that will become executable.
    const projectExts = (inventory()?.items ?? []).filter(
      (item) => item.type === 'extensions' && item.scope === 'project'
    )
    if (projectExts.length > 0 && !pendingTrustConfirm()) {
      setPendingTrustConfirm(true)
      return
    }
    setPendingTrustConfirm(false)
    try {
      await window.openpi.setWorkspaceTrust(props.cwd, true)
      await loadInventory()
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <Dialog open={props.open} onOpenChange={(isOpen) => !isOpen && props.onClose()}>
        <Dialog.Portal>
          <Dialog.Overlay class="customizations-overlay" />
          <Dialog.Content
            class="customizations-modal"
            aria-describedby="customizations-description"
          >
            <Dialog.Title style={VISUALLY_HIDDEN_STYLE}>Customize OpenPi</Dialog.Title>
            <Dialog.Description id="customizations-description" style={VISUALLY_HIDDEN_STYLE}>
              Manage Pi resources and settings for this workspace.
            </Dialog.Description>

            <CustomizationsRail
              activeType={activeType()}
              counts={counts()}
              appName={props.appName}
              appVersionLabel={props.appVersionLabel}
              onSelectTab={setActiveType}
              onOpenChangelog={() => setChangelogOpen(true)}
            />

            <div class="customizations-main">
              <main
                ref={(element) => {
                  contentEl = element
                }}
                class="customizations-content"
              >
                <div class={`customizations-page-shell customizations-page-shell-${activeType()}`}>
                  <WorkspaceTrustBanner
                    visible={
                      activeType() === 'extensions' &&
                      projectExtensions().length > 0 &&
                      inventory()?.workspaceTrusted === false
                    }
                    projectExtensions={projectExtensions()}
                    pendingConfirm={pendingTrustConfirm()}
                    onTrust={() => void trustWorkspace()}
                    onCancelConfirm={() => setPendingTrustConfirm(false)}
                  />

                  <Show when={activeType() === 'settings'}>
                    <SettingsPane hasCwd={Boolean(props.cwd)} onError={props.onError} />
                  </Show>
                  <Show when={activeType() === 'general'}>
                    <GeneralPane onError={props.onError} themeItems={themeItems()} />
                  </Show>
                  <Show when={activeType() === 'keybindings'}>
                    <KeybindingsPane />
                  </Show>
                  <Show when={activeType() === 'packages'}>
                    <PackagesPane
                      items={activeItems()}
                      loading={loading()}
                      onReload={loadInventory}
                      onError={props.onError}
                    />
                  </Show>
                  <Show when={activeType() === 'themes'}>
                    <ThemesPane items={activeItems()} loading={loading()} />
                  </Show>
                  <Show when={activeType() === 'prompts'}>
                    <PromptsPane items={activeItems()} loading={loading()} />
                  </Show>
                  <Show when={activeType() === 'skills'}>
                    <SkillsPane items={activeItems()} loading={loading()} />
                  </Show>
                  <Show when={activeType() === 'extensions'}>
                    <ExtensionsPane
                      items={activeItems()}
                      mcpStatus={inventory()?.mcpStatus}
                      loading={loading()}
                      workspaceTrusted={inventory()?.workspaceTrusted}
                      onTrustWorkspace={props.cwd ? () => void trustWorkspace() : undefined}
                      onToggleExtension={(id, enabled) => {
                        void window.openpi.setExtensionEnabled(id, enabled)
                      }}
                      onReload={() => {
                        void loadInventory()
                      }}
                    />
                  </Show>
                  <Show when={diagnostics().length > 0}>
                    <section class="diagnostics-panel">
                      <h3>Diagnostics</h3>
                      <div class="diagnostics-list">
                        <For each={diagnostics()}>
                          {(diagnostic) => (
                            <div class="diagnostic-row">
                              <Badge>{diagnostic.type}</Badge>
                              <span>{diagnostic.message}</span>
                            </div>
                          )}
                        </For>
                      </div>
                    </section>
                  </Show>
                </div>
              </main>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>
      <ChangelogModal open={changelogOpen()} onClose={() => setChangelogOpen(false)} />
    </>
  )
}
