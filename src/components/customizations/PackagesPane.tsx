import { ShieldAlert } from '@/lib/icons'
import { For, Show } from 'solid-js'
import type { CustomizationItem } from '../../lib/ipc'

const SCOPE_LABELS: Record<CustomizationItem['scope'], string> = {
  user: 'Global',
  project: 'Project',
  temporary: 'Temporary',
}

interface PackagesPaneProps {
  items: CustomizationItem[]
  loading: boolean
}

export function PackagesPane(props: PackagesPaneProps) {
  return (
    <div class="pkg-pane">
      <div class="pkg-security-bar">
        <ShieldAlert size={14} class="pkg-security-icon" />
        <span>
          OpenPi runs natively on <strong>@earendil-works/pi-durable</strong>. Third-party npm/git
          package installation and removal are retired in the durable runtime — use{' '}
          <strong>Skills</strong> (<code>~/.pi/agent/skills/</code>, <code>.pi/skills/</code>),{' '}
          <strong>Prompts</strong> (<code>~/.pi/agent/prompts/</code>, <code>.pi/prompts/</code>),
          and <strong>MCP</strong> (<code>.pi/mcp.json</code>) instead.
        </span>
      </div>

      <Show
        when={!props.loading}
        fallback={<div class="pkg-empty">Loading discovered entries…</div>}
      >
        <Show
          when={props.items.length > 0}
          fallback={
            <div class="pkg-empty">
              No legacy packages configured. Manage capabilities via Skills, Prompts, or MCP.
            </div>
          }
        >
          <div class="flex flex-col gap-2">
            <For each={props.items}>
              {(item) => (
                <div class="flex items-center justify-between rounded-md border border-[var(--hairline)] bg-[var(--surface-inset)] px-3 py-2 text-xs">
                  <span class="font-medium">{item.name}</span>
                  <span class="opacity-65">
                    {SCOPE_LABELS[item.scope]} · read-only (inactive on durable runtime)
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  )
}
