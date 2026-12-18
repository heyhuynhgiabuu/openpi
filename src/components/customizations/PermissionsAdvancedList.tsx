import { Show } from 'solid-js'
import type { PermissionRule } from '../../lib/permissionTypes'
import type { PermissionSubView } from './PermissionsRulesDrawer'

interface PermissionsAdvancedListProps {
  rules: readonly PermissionRule[]
  onOpen: (view: PermissionSubView) => void
}

export function PermissionsAdvancedList(props: PermissionsAdvancedListProps) {
  const count = (cats: readonly string[]) =>
    props.rules.filter((r) => cats.includes(r.category)).length

  return (
    <>
      <div class="osp-row">
        <div class="osp-row-left">
          <div class="osp-row-name">
            MCP tools
            <Show when={count(['mcp_tool']) > 0}>
              <span class="osp-perm-count">{count(['mcp_tool'])}</span>
            </Show>
          </div>
          <div class="osp-row-desc">Configure external tools via Model Context Protocol.</div>
        </div>
        <div class="osp-row-right">
          <button type="button" class="osp-action-btn" onClick={() => props.onOpen('mcp')}>
            Open
          </button>
        </div>
      </div>

      <div class="osp-row">
        <div class="osp-row-left">
          <div class="osp-row-name">
            Browser URLs
            <Show when={count(['browser_url']) > 0}>
              <span class="osp-perm-count">{count(['browser_url'])}</span>
            </Show>
          </div>
          <div class="osp-row-desc">
            Configure allowed and denied origins for the in-app Browser tab.
          </div>
        </div>
        <div class="osp-row-right">
          <button type="button" class="osp-action-btn" onClick={() => props.onOpen('browser')}>
            Open
          </button>
        </div>
      </div>

      <div class="osp-row">
        <div class="osp-row-left">
          <div class="osp-row-name">
            Network egress
            <Show when={count(['network_host']) > 0}>
              <span class="osp-perm-count">{count(['network_host'])}</span>
            </Show>
          </div>
          <div class="osp-row-desc">
            Configure allowed and denied outbound hosts for local sandboxed shell commands.
          </div>
        </div>
        <div class="osp-row-right">
          <button type="button" class="osp-action-btn" onClick={() => props.onOpen('network')}>
            Open
          </button>
        </div>
      </div>

      <div class="osp-row">
        <div class="osp-row-left">
          <div class="osp-row-name">
            File tool rules
            <Show when={count(['file_read', 'file_write']) > 0}>
              <span class="osp-perm-count">{count(['file_read', 'file_write'])}</span>
            </Show>
          </div>
          <div class="osp-row-desc">
            Configure allowed, ask, and denied paths for file reads and writes.
          </div>
        </div>
        <div class="osp-row-right">
          <button type="button" class="osp-action-btn" onClick={() => props.onOpen('file')}>
            Open
          </button>
        </div>
      </div>

      <div class="osp-row osp-row-last">
        <div class="osp-row-left">
          <div class="osp-row-name">Workspace trust &amp; capabilities</div>
          <div class="osp-row-desc">
            Review trust boundaries for project MCP, agents, and remote clients.
          </div>
        </div>
        <div class="osp-row-right">
          <button type="button" class="osp-action-btn" onClick={() => props.onOpen('trust')}>
            Open
          </button>
        </div>
      </div>
    </>
  )
}
