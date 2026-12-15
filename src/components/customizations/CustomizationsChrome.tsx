import {
  Blocks,
  FileText,
  Keyboard,
  Package,
  Palette,
  SlidersHorizontal,
  ToggleLeft,
  WandSparkles,
  Wrench,
} from '@/lib/icons'
import { For, Show } from 'solid-js'
import type { CustomizationItem, CustomizationType, ProjectTrustConfigItem } from '../../lib/ipc'
import { Badge } from '../common/Badge'
import type { ActiveTab } from './CustomizationsModal'

type NavItem = {
  type: ActiveTab
  label: string
  icon: typeof Wrench
}

type NavGroup = {
  label: string
  items: NavItem[]
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Resources',
    items: [
      { type: 'extensions', label: 'Extensions', icon: Wrench },
      { type: 'skills', label: 'Skills', icon: Blocks },
      { type: 'prompts', label: 'Prompts', icon: WandSparkles },
      { type: 'themes', label: 'Themes', icon: Palette },
      { type: 'packages', label: 'Packages', icon: Package },
    ],
  },
  {
    label: 'Pi',
    items: [{ type: 'settings', label: 'Settings', icon: SlidersHorizontal }],
  },
  {
    label: 'Desktop',
    items: [
      { type: 'general', label: 'General', icon: ToggleLeft },
      { type: 'keybindings', label: 'Keybindings', icon: Keyboard },
    ],
  },
]

export function CustomizationsRail(props: {
  activeType: ActiveTab
  counts: Record<CustomizationType, number>
  appName: string
  appVersionLabel: string | null
  onSelectTab: (tab: ActiveTab) => void
  onOpenChangelog: () => void
}) {
  return (
    <aside class="customizations-rail">
      <nav class="customizations-nav" aria-label="Customization sections">
        <For each={NAV_GROUPS}>
          {(group) => (
            <section class="customizations-nav-group">
              <div class="customizations-nav-group-label">{group.label}</div>
              <div class="customizations-nav-group-items">
                <For each={group.items}>
                  {(item) => {
                    const Icon = item.icon
                    const count = () =>
                      item.type === 'settings' ||
                      item.type === 'general' ||
                      item.type === 'keybindings'
                        ? null
                        : props.counts[item.type as CustomizationType]
                    const active = () => item.type === props.activeType
                    return (
                      <button
                        type="button"
                        class={active() ? 'customizations-tab is-active' : 'customizations-tab'}
                        onClick={() => props.onSelectTab(item.type)}
                      >
                        <span class="customizations-tab-main">
                          <Icon size={15} />
                          <span>{item.label}</span>
                        </span>
                        <Show when={count() != null}>
                          <Badge>{count() as number}</Badge>
                        </Show>
                      </button>
                    )
                  }}
                </For>
              </div>
            </section>
          )}
        </For>
        <div class="customizations-rail-brand">
          <div>
            <span class="customizations-rail-brand-name">{props.appName}</span>
            <Show when={props.appVersionLabel}>
              {(versionLabel) => (
                <span class="customizations-rail-brand-version">{versionLabel()}</span>
              )}
            </Show>
          </div>
          <button
            type="button"
            class="customizations-whats-new"
            onClick={() => props.onOpenChangelog()}
          >
            <FileText size={13} />
            What's New
          </button>
        </div>
      </nav>
    </aside>
  )
}

export function WorkspaceTrustBanner(props: {
  visible: boolean
  projectExtensions: CustomizationItem[]
  projectTrustItems?: ProjectTrustConfigItem[]
  pendingConfirm: boolean
  onTrust: () => void
  onCancelConfirm: () => void
}) {
  const trustItems = () => {
    if (props.projectTrustItems && props.projectTrustItems.length > 0) {
      return props.projectTrustItems.map((item) => ({
        title: item.label,
        detail: item.kind,
      }))
    }
    return props.projectExtensions.map((ext) => ({
      title: ext.name,
      detail: ext.path?.replace(/^\/Users\/[^/]+\//, '~/') ?? 'extensions',
    }))
  }

  return (
    <Show when={props.visible}>
      <div class="trust-banner">
        <Wrench size={16} />
        <div>
          <strong>Project-local configuration is not trusted</strong>
          <span>
            {trustItems().length} project-local executable{' '}
            {trustItems().length === 1 ? 'item' : 'items'} (.pi/mcp.json, .pi/agents,
            .pi/settings.json, .pi/extensions) require explicit workspace trust before OpenPi will
            load them.
          </span>
        </div>
        <Show
          when={props.pendingConfirm}
          fallback={
            <button type="button" class="trust-banner-action" onClick={() => props.onTrust()}>
              Trust workspace
            </button>
          }
        >
          <div class="trust-confirm-panel">
            <p class="trust-confirm-warning">
              ⚠ The following project-local files will be trusted and allowed to run or configure
              tools, MCP servers, or subagents. Review source before trusting.
            </p>
            <ul class="trust-confirm-list">
              <For each={trustItems()}>
                {(item) => (
                  <li>
                    <strong>{item.title}</strong>
                    <span class="trust-confirm-path">{item.detail}</span>
                  </li>
                )}
              </For>
            </ul>
            <div class="trust-confirm-actions">
              <button
                type="button"
                class="trust-banner-action trust-banner-action-danger"
                onClick={() => props.onTrust()}
              >
                Confirm trust
              </button>
              <button
                type="button"
                class="trust-banner-action trust-banner-action-cancel"
                onClick={() => props.onCancelConfirm()}
              >
                Cancel
              </button>
            </div>
          </div>
        </Show>
      </div>
    </Show>
  )
}
