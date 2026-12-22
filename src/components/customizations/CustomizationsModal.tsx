import { X } from '@/lib/icons'
import { Dialog } from '@kobalte/core/dialog'
import { createMemo, For, Show } from 'solid-js'
import {
  CUSTOMIZATIONS_TABS,
  isCustomizationsTab,
  resolveCustomizationsTab,
  WIDE_TABS,
  type ActiveTab,
} from '../../lib/customizationsTabs'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import type { ModelInfo, SessionReady } from '../../lib/ipc'
import { ChangelogModal } from '../ChangelogModal'
import { Badge } from '../common/Badge'
import { AppearancePane } from './AppearancePane'
import { CustomizationsRail, WorkspaceTrustBanner } from './CustomizationsChrome'
import { ExtensionsPane } from './ExtensionsPane'
import { GeneralPane } from './GeneralPane'
import { KeybindingsPane } from './KeybindingsPane'
import { ModelsPane } from './ModelsPane'
import { NotificationsPane } from './NotificationsPane'
import { PermissionsPane } from './PermissionsPane'
import { PromptsPane } from './PromptsPane'
import { RemotePane } from './RemotePane'
import { RuntimePane } from './RuntimePane'
import { SettingsSearchResults } from './SettingsSearchResults'
import { SkillsPane } from './SkillsPane'
import { useCustomizationsModalState } from './useCustomizationsModalState'

export { CUSTOMIZATIONS_TABS, isCustomizationsTab, resolveCustomizationsTab, type ActiveTab }

interface CustomizationsModalProps {
  open: boolean
  appName: string
  appVersionLabel: string | null
  models: ModelInfo[]
  currentModel: SessionReady['model']
  onSelectModel: (model: ModelInfo) => void
  onClose: () => void
  onError: (message: string) => void
  cwd: string | null
  initialTab?: ActiveTab
  initialTabNonce?: number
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
  const state = useCustomizationsModalState({
    open: () => props.open,
    cwd: () => props.cwd,
    initialTab: () => props.initialTab,
    initialTabNonce: () => props.initialTabNonce,
    onError: props.onError,
    onClose: props.onClose,
  })

  const isSearching = createMemo(() => state.searchQuery().trim().length > 0)
  const isWide = createMemo(() => !isSearching() && WIDE_TABS.has(state.activeType()))
  const trustBannerVisible = createMemo(() => !isSearching() && state.trustBannerVisible())

  return (
    <>
      <Dialog open={props.open} onOpenChange={(isOpen) => !isOpen && state.handleClose()}>
        <Dialog.Portal>
          <Dialog.Overlay class="customizations-overlay" />
          <Dialog.Content
            class="customizations-modal"
            aria-describedby="customizations-description"
            onEscapeKeyDown={state.handleEscapeKeyDown}
          >
            <Dialog.Title style={VISUALLY_HIDDEN_STYLE}>OpenPi Settings</Dialog.Title>
            <Dialog.Description id="customizations-description" style={VISUALLY_HIDDEN_STYLE}>
              Manage OpenPi preferences, agent models, permissions, resources, and system settings.
            </Dialog.Description>

            <CustomizationsRail
              activeType={state.activeType()}
              counts={state.counts()}
              searchQuery={state.searchQuery()}
              onSearchChange={state.setSearchQuery}
              onSearchKeyDown={state.handleSearchKeyDown}
              appName={props.appName}
              appVersionLabel={props.appVersionLabel}
              onSelectTab={state.selectTab}
              onOpenChangelog={() => state.setChangelogOpen(true)}
            />

            <div class="customizations-main">
              <Dialog.CloseButton class="customizations-close-btn" aria-label="Close settings">
                <X size={15} />
              </Dialog.CloseButton>

              <main ref={state.setContentEl} class="customizations-content">
                <div
                  class={`customizations-page-shell${isWide() ? ' is-wide' : ''}`}
                  data-highlight-section={state.highlightedSectionId() ?? undefined}
                >
                  <WorkspaceTrustBanner
                    visible={trustBannerVisible()}
                    projectExtensions={state.projectExtensions()}
                    projectTrustItems={state.projectTrustItems()}
                    pendingConfirm={state.pendingTrustConfirm()}
                    onTrust={() => void state.trustWorkspace()}
                    onCancelConfirm={() => state.setPendingTrustConfirm(false)}
                  />

                  <Show
                    when={!isSearching()}
                    fallback={
                      <SettingsSearchResults
                        query={state.searchQuery()}
                        groups={state.searchGroups()}
                        activeIndex={state.searchActiveIndex()}
                        onHoverIndex={state.setSearchActiveIndex}
                        onSelect={state.jumpToSearchResult}
                        onClear={() => state.setSearchQuery('')}
                      />
                    }
                  >
                    <Show when={state.activeType() === 'general'}>
                      <GeneralPane
                        appVersionLabel={props.appVersionLabel}
                        highlightedSectionId={state.highlightedSectionId()}
                        onError={props.onError}
                      />
                    </Show>
                    <Show when={state.activeType() === 'appearance'}>
                      <AppearancePane
                        themeItems={state.themeItems()}
                        loading={state.loading()}
                        targetSectionId={state.pendingTarget()?.id ?? state.highlightedSectionId()}
                        highlightedSectionId={state.highlightedSectionId()}
                        onBeforeApplyTheme={state.piSettings.flushPendingSave}
                        onAfterApplyTheme={() => state.piSettings.load()}
                        onError={props.onError}
                      />
                    </Show>
                    <Show when={state.activeType() === 'notifications'}>
                      <NotificationsPane
                        highlightedSectionId={state.highlightedSectionId()}
                        onSoundMenuChange={state.setSoundMenuOpen}
                        registerSoundMenuCloser={state.registerSoundMenu}
                        onError={props.onError}
                      />
                    </Show>
                    <Show when={state.activeType() === 'keybindings'}>
                      <div data-setting-section="keybindings">
                        <KeybindingsPane />
                      </div>
                    </Show>
                    <Show when={state.activeType() === 'models'}>
                      <ModelsPane
                        hasCwd={Boolean(props.cwd)}
                        piSettings={state.piSettings}
                        highlightedSectionId={state.highlightedSectionId()}
                      />
                    </Show>
                    <Show when={state.activeType() === 'permissions'}>
                      <PermissionsPane
                        highlightedSectionId={state.highlightedSectionId()}
                        onError={props.onError}
                      />
                    </Show>
                    <Show when={state.activeType() === 'runtime'}>
                      <RuntimePane
                        hasCwd={Boolean(props.cwd)}
                        piSettings={state.piSettings}
                        highlightedSectionId={state.highlightedSectionId()}
                      />
                    </Show>
                    <Show when={state.activeType() === 'extensions'}>
                      <div data-setting-section="mcp">
                        <ExtensionsPane
                          items={state.activeItems()}
                          mcpStatus={state.inventory()?.mcpStatus}
                          loading={state.loading()}
                          workspaceTrusted={state.inventory()?.workspaceTrusted}
                          highlightedSectionId={state.highlightedSectionId()}
                          onTrustWorkspace={
                            props.cwd ? () => void state.trustWorkspace() : undefined
                          }
                          onError={props.onError}
                          onReload={() => void state.loadInventory()}
                        />
                      </div>
                    </Show>
                    <Show when={state.activeType() === 'skills'}>
                      <div data-setting-section="skills">
                        <SkillsPane items={state.activeItems()} loading={state.loading()} />
                      </div>
                    </Show>
                    <Show when={state.activeType() === 'prompts'}>
                      <div data-setting-section="prompts">
                        <PromptsPane items={state.activeItems()} loading={state.loading()} />
                      </div>
                    </Show>
                    <Show
                      when={
                        state.activeType() === 'remote' &&
                        (runtimeCapabilities().canManageRemoteHost ||
                          runtimeCapabilities().canManageDevices)
                      }
                    >
                      <RemotePane
                        highlightedSectionId={state.highlightedSectionId()}
                        onError={props.onError}
                      />
                    </Show>
                    <Show when={state.diagnostics().length > 0}>
                      <section class="diagnostics-panel">
                        <h3>Diagnostics</h3>
                        <div class="diagnostics-list">
                          <For each={state.diagnostics()}>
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
                  </Show>
                </div>
              </main>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>
      <ChangelogModal open={state.changelogOpen()} onClose={() => state.setChangelogOpen(false)} />
    </>
  )
}
