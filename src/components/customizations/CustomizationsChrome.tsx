import {
  Bell,
  Blocks,
  Cpu,
  FileText,
  Globe,
  Keyboard,
  Palette,
  Search,
  Settings,
  Shield,
  Sparkles,
  WandSparkles,
  Wrench,
  X,
} from '@/lib/icons'
import { For, Show } from 'solid-js'
import type { ActiveTab } from '../../lib/customizationsTabs'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import type { CustomizationItem, CustomizationType, ProjectTrustConfigItem } from '../../lib/ipc'
import { Badge } from '../common/Badge'

interface NavItem {
  type: ActiveTab
  label: string
  icon: typeof Wrench
}

interface NavGroup {
  label: string
  items: NavItem[]
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Preferences',
    items: [
      { type: 'general', label: 'General', icon: Settings },
      { type: 'appearance', label: 'Appearance', icon: Palette },
      { type: 'notifications', label: 'Notifications', icon: Bell },
      { type: 'keybindings', label: 'Keyboard Shortcuts', icon: Keyboard },
    ],
  },
  {
    label: 'Agent',
    items: [
      { type: 'models', label: 'Models', icon: Sparkles },
      { type: 'permissions', label: 'Permissions', icon: Shield },
      { type: 'runtime', label: 'Runtime', icon: Cpu },
    ],
  },
  {
    label: 'Resources',
    items: [
      { type: 'extensions', label: 'Tools & MCP', icon: Wrench },
      { type: 'skills', label: 'Skills', icon: Blocks },
      { type: 'prompts', label: 'Prompts', icon: WandSparkles },
    ],
  },
  {
    label: 'System',
    items: [{ type: 'remote', label: 'Remote & Network', icon: Globe }],
  },
]

const COUNT_TABS: ReadonlySet<ActiveTab> = new Set(['extensions', 'skills', 'prompts'])

export function CustomizationsRail(props: {
  activeType: ActiveTab
  counts: Record<CustomizationType, number>
  searchQuery: string
  onSearchChange: (value: string) => void
  onSearchKeyDown?: (event: KeyboardEvent) => void
  appName: string
  appVersionLabel: string | null
  onSelectTab: (tab: ActiveTab) => void
  onOpenChangelog: () => void
}) {
  return (
    <aside class="customizations-rail">
      <div class="customizations-search-wrap">
        <Search size={13} class="customizations-search-icon" aria-hidden="true" />
        <input
          type="text"
          class="customizations-search-input"
          value={props.searchQuery}
          placeholder="Search settings"
          aria-label="Search settings"
          onInput={(event) => props.onSearchChange(event.currentTarget.value)}
          onKeyDown={(event) => props.onSearchKeyDown?.(event)}
        />
        <Show when={props.searchQuery}>
          <button
            type="button"
            class="customizations-search-clear"
            aria-label="Clear search"
            onClick={() => props.onSearchChange('')}
          >
            <X size={12} />
          </button>
        </Show>
      </div>

      <nav class="customizations-nav" aria-label="Settings sections">
        <For
          each={NAV_GROUPS.filter(
            (group) =>
              runtimeCapabilities().canManageRemoteHost ||
              runtimeCapabilities().canManageDevices ||
              group.items.some((item) => item.type !== 'remote')
          )}
        >
          {(group) => (
            <section class="customizations-nav-group">
              <div class="customizations-nav-group-label">{group.label}</div>
              <div class="customizations-nav-group-items">
                <For each={group.items}>
                  {(item) => {
                    const Icon = item.icon
                    const count = () =>
                      COUNT_TABS.has(item.type)
                        ? props.counts[item.type as CustomizationType]
                        : null
                    const active = () => !props.searchQuery.trim() && item.type === props.activeType
                    return (
                      <button
                        type="button"
                        data-tab={item.type}
                        aria-current={active() ? 'page' : undefined}
                        class={active() ? 'customizations-tab is-active' : 'customizations-tab'}
                        onClick={() => props.onSelectTab(item.type)}
                      >
                        <span class="customizations-tab-main">
                          <Icon size={14} />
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
