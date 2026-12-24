import { ArrowLeft } from '@/lib/icons'
import { createMemo, For, Show } from 'solid-js'
import { CURATED_EGRESS_ALLOWLIST } from '../../lib/egressAllowlist'
import type {
  AddPermissionRuleInput,
  PermissionRule,
  PermissionScope,
  SandboxStatus,
} from '../../lib/permissionTypes'
import { PermissionsRuleCategoryList } from './PermissionsRuleCategoryList'

export type PermissionSubView = 'file' | 'mcp' | 'browser' | 'network' | 'trust'

interface PermissionsRulesDrawerProps {
  view: PermissionSubView
  scope: PermissionScope
  rules: readonly PermissionRule[]
  sandbox?: SandboxStatus
  disabled?: boolean
  onScopeChange: (scope: PermissionScope) => void
  onBack: () => void
  onAddRule: (input: AddPermissionRuleInput) => Promise<boolean>
  onDeleteRule: (id: string) => Promise<void>
}

export function PermissionsRulesDrawer(props: PermissionsRulesDrawerProps) {
  const title = () => {
    switch (props.view) {
      case 'file':
        return 'File Tool Rules'
      case 'mcp':
        return 'MCP Tool Rules'
      case 'browser':
        return 'Browser URL Rules'
      case 'network':
        return 'Network Egress Rules'
      case 'trust':
        return 'Workspace Trust & Capabilities'
      default: {
        const exhaustive: never = props.view
        return exhaustive
      }
    }
  }

  const readPlaceholder = createMemo(() =>
    props.scope === 'remote' ? '/srv/app/config' : '/path/to/file-or-dir'
  )
  const writePlaceholder = createMemo(() =>
    props.scope === 'remote' ? '/srv/app/src' : '/path/to/file-or-dir'
  )

  return (
    <div class="osp-perm-drawer">
      <div class="osp-perm-drawer-head">
        <button type="button" class="osp-action-btn osp-perm-back" onClick={props.onBack}>
          <ArrowLeft size={12} />
          Back
        </button>
        <div class="osp-row-name">{title()}</div>
      </div>

      <Show when={props.view !== 'trust' && props.view !== 'network'}>
        <div class="osp-perm-tabs" role="tablist" aria-label="Permission environment scope">
          <button
            type="button"
            role="tab"
            aria-selected={props.scope === 'local' ? 'true' : 'false'}
            class={`osp-perm-tab${props.scope === 'local' ? ' is-active' : ''}`}
            onClick={() => props.onScopeChange('local')}
          >
            This Computer
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={props.scope === 'remote' ? 'true' : 'false'}
            class={`osp-perm-tab${props.scope === 'remote' ? ' is-active' : ''}`}
            onClick={() => props.onScopeChange('remote')}
          >
            Remote
          </button>
        </div>
      </Show>

      <Show when={props.view === 'file'}>
        <div class="osp-perm-note">
          <Show
            when={props.scope === 'local' && props.sandbox?.active}
            fallback={
              <Show
                when={props.scope === 'remote'}
                fallback={
                  <>
                    Applies to file tools (<code>read</code>, <code>write</code>, <code>edit</code>
                    ). Terminal commands are not OS-sandboxed on this host; hard secret,{' '}
                    <code>.git</code>, and app data rules always apply.
                  </>
                }
              >
                Applies to remote file tools (<code>read</code>, <code>write</code>,{' '}
                <code>edit</code>). Remote SSH shell commands are not OS-sandboxed; hard secret,{' '}
                <code>.git</code>, and app data rules always apply.
              </Show>
            }
          >
            Applies to file tools (<code>read</code>, <code>write</code>, <code>edit</code>). Local
            agent shell commands are{' '}
            {props.sandbox?.backend === 'linux-bwrap' ? 'Linux bubblewrap' : 'macOS'}{' '}
            filesystem-sandboxed to the workspace
            {props.sandbox?.scope === 'filesystem-network'
              ? ' with network egress locked to the local allowlist proxy'
              : ' (network is not sandboxed)'}
            ; hard secret, <code>.git</code>, and app data rules always apply.
          </Show>
        </div>
        <PermissionsRuleCategoryList
          title="File reads"
          description="Allow, ask, or deny read tool access to specific files or directories."
          placeholder={readPlaceholder()}
          category="file_read"
          scope={props.scope}
          actions={['allow', 'ask', 'deny']}
          rules={props.rules}
          disabled={props.disabled}
          onAdd={props.onAddRule}
          onDelete={props.onDeleteRule}
        />
        <PermissionsRuleCategoryList
          title="File writes"
          description="Allow, ask, or deny write/edit tool access to specific files or directories."
          placeholder={writePlaceholder()}
          category="file_write"
          scope={props.scope}
          actions={['allow', 'ask', 'deny']}
          rules={props.rules}
          disabled={props.disabled}
          onAdd={props.onAddRule}
          onDelete={props.onDeleteRule}
        />
      </Show>

      <Show when={props.view === 'mcp'}>
        <PermissionsRuleCategoryList
          title="MCP tools"
          description="Control external Model Context Protocol tools by exact name or server wildcard."
          placeholder="e.g., mcp__github__* or mcp__github__create_issue"
          category="mcp_tool"
          scope={props.scope}
          actions={['allow', 'ask', 'deny']}
          rules={props.rules}
          disabled={props.disabled}
          onAdd={props.onAddRule}
          onDelete={props.onDeleteRule}
        />
      </Show>

      <Show when={props.view === 'browser'}>
        <div class="osp-perm-note">
          Applies to the in-app Browser tab (<code>openpi.browser</code>). Terminal commands and
          external MCP servers are outside this filter.
        </div>
        <PermissionsRuleCategoryList
          title="Allowed & denied origins"
          description="Allow or deny agent navigation to specific URLs or domains (stored as canonical origin)."
          placeholder="e.g., https://example.com"
          category="browser_url"
          scope={props.scope}
          actions={['allow', 'deny']}
          rules={props.rules}
          disabled={props.disabled}
          onAdd={props.onAddRule}
          onDelete={props.onDeleteRule}
        />
      </Show>

      <Show when={props.view === 'network'}>
        <div class="osp-perm-note">
          Applies to local macOS sandboxed agent shell commands when{' '}
          <strong>Sandbox agent network egress</strong> is enabled (including YOLO mode). Only
          HTTP/HTTPS ports 80 and 443 are permitted; unknown hosts fail closed with HTTP 403 and log
          the blocked host in Output. Private, loopback, and cloud metadata IPs are always blocked.
        </div>
        <div class="osp-perm-group">
          <div class="osp-perm-group-head">
            <div>
              <div class="osp-row-name">Built-in developer registries</div>
              <div class="osp-row-desc">
                Allowed by default while egress sandboxing is on. Add an explicit Deny rule below to
                block any built-in host.
              </div>
            </div>
          </div>
          <div class="osp-perm-curated-list">
            <For each={CURATED_EGRESS_ALLOWLIST}>
              {(host) => <code class="osp-perm-curated-chip">{host}</code>}
            </For>
          </div>
        </div>
        <PermissionsRuleCategoryList
          title="Custom host rules"
          description="Allow or deny outbound HTTP/HTTPS hosts by exact domain or *.subdomain wildcard."
          placeholder="e.g., api.stripe.com or *.npmjs.org"
          category="network_host"
          scope="local"
          actions={['allow', 'deny']}
          rules={props.rules}
          disabled={props.disabled}
          onAdd={props.onAddRule}
          onDelete={props.onDeleteRule}
        />
      </Show>

      <Show when={props.view === 'trust'}>
        <div class="osp-perm-note">
          Coca runs on the durable runtime: legacy CLI <code>.ts</code> extensions are inactive.
          Project-local <code>.pi/mcp.json</code>, <code>.pi/agents/*.md</code>, and project
          settings require Workspace Trust (managed per workspace in the Customizations modal).
          Remote mobile clients cannot modify permission modes or persistent rules.
        </div>
      </Show>
    </div>
  )
}
