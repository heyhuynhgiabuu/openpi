import { ArrowLeft, Trash2 } from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import {
  permissionRuleActionSchema,
  type AddPermissionRuleInput,
  type PermissionRule,
  type PermissionRuleAction,
  type PermissionRuleCategory,
  type PermissionScope,
  type SandboxStatus,
} from '../../lib/permissionTypes'

export type PermissionSubView = 'file' | 'mcp' | 'browser' | 'trust'

interface PermissionsRulesDrawerProps {
  view: PermissionSubView
  scope: PermissionScope
  rules: readonly PermissionRule[]
  sandbox?: SandboxStatus
  onScopeChange: (scope: PermissionScope) => void
  onBack: () => void
  onAddRule: (input: AddPermissionRuleInput) => Promise<boolean>
  onDeleteRule: (id: string) => Promise<void>
}

function RuleCategoryList(props: {
  title: string
  description: string
  placeholder: string
  category: PermissionRuleCategory
  scope: PermissionScope
  actions: readonly PermissionRuleAction[]
  rules: readonly PermissionRule[]
  onAdd: (input: AddPermissionRuleInput) => Promise<boolean>
  onDelete: (id: string) => Promise<void>
}) {
  const [action, setAction] = createSignal<PermissionRuleAction>(props.actions[0] ?? 'allow')
  const [pattern, setPattern] = createSignal('')
  const [submitting, setSubmitting] = createSignal(false)

  const filtered = () =>
    props.rules.filter((r) => r.scope === props.scope && r.category === props.category)

  const submit = () => {
    const trimmed = pattern().trim()
    if (!trimmed || submitting()) return
    setSubmitting(true)
    void props
      .onAdd({
        scope: props.scope,
        category: props.category,
        action: action(),
        pattern: trimmed,
      })
      .then((ok) => {
        if (ok) setPattern('')
      })
      .finally(() => setSubmitting(false))
  }

  return (
    <div class="osp-perm-group">
      <div class="osp-perm-group-head">
        <div>
          <div class="osp-row-name">{props.title}</div>
          <div class="osp-row-desc">{props.description}</div>
        </div>
      </div>

      <div class="osp-perm-add-row">
        <select
          class="osp-select osp-perm-action-select"
          value={action()}
          aria-label={`${props.title} action`}
          onChange={(e) => {
            const parsed = permissionRuleActionSchema.safeParse(e.currentTarget.value)
            if (parsed.success) setAction(parsed.data)
          }}
        >
          <For each={props.actions}>
            {(opt) => <option value={opt}>{opt[0]?.toUpperCase() + opt.slice(1)}</option>}
          </For>
        </select>
        <input
          type="text"
          class="osp-input osp-perm-pattern-input"
          placeholder={props.placeholder}
          value={pattern()}
          onInput={(e) => setPattern(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
          }}
        />
        <button
          type="button"
          class="osp-action-btn"
          disabled={!pattern().trim() || submitting()}
          onClick={submit}
        >
          Add
        </button>
      </div>

      <Show
        when={filtered().length > 0}
        fallback={<div class="osp-row-desc osp-perm-empty">No rules configured yet.</div>}
      >
        <div class="osp-perm-list">
          <For each={filtered()}>
            {(rule) => (
              <div class="osp-perm-rule-row">
                <span class={`osp-perm-action-pill is-${rule.action}`}>
                  {rule.action[0]?.toUpperCase() + rule.action.slice(1)}
                </span>
                <code class="osp-perm-pattern">{rule.pattern}</code>
                <button
                  type="button"
                  class="osp-reset-btn"
                  aria-label={`Remove rule ${rule.pattern}`}
                  onClick={() => void props.onDelete(rule.id)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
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

      <Show when={props.view !== 'trust'}>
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
            agent shell commands are macOS filesystem-sandboxed to the workspace (network is not
            sandboxed); hard secret, <code>.git</code>, and app data rules always apply.
          </Show>
        </div>
        <RuleCategoryList
          title="File reads"
          description="Allow, ask, or deny read tool access to specific files or directories."
          placeholder={readPlaceholder()}
          category="file_read"
          scope={props.scope}
          actions={['allow', 'ask', 'deny']}
          rules={props.rules}
          onAdd={props.onAddRule}
          onDelete={props.onDeleteRule}
        />
        <RuleCategoryList
          title="File writes"
          description="Allow, ask, or deny write/edit tool access to specific files or directories."
          placeholder={writePlaceholder()}
          category="file_write"
          scope={props.scope}
          actions={['allow', 'ask', 'deny']}
          rules={props.rules}
          onAdd={props.onAddRule}
          onDelete={props.onDeleteRule}
        />
      </Show>

      <Show when={props.view === 'mcp'}>
        <RuleCategoryList
          title="MCP tools"
          description="Control external Model Context Protocol tools by exact name or server wildcard."
          placeholder="e.g., mcp__github__* or mcp__github__create_issue"
          category="mcp_tool"
          scope={props.scope}
          actions={['allow', 'ask', 'deny']}
          rules={props.rules}
          onAdd={props.onAddRule}
          onDelete={props.onDeleteRule}
        />
      </Show>

      <Show when={props.view === 'browser'}>
        <div class="osp-perm-note">
          Applies to the in-app Browser tab (<code>openpi.browser</code>). Terminal commands and
          external MCP servers are outside this filter.
        </div>
        <RuleCategoryList
          title="Allowed & denied origins"
          description="Allow or deny agent navigation to specific URLs or domains (stored as canonical origin)."
          placeholder="e.g., https://example.com"
          category="browser_url"
          scope={props.scope}
          actions={['allow', 'deny']}
          rules={props.rules}
          onAdd={props.onAddRule}
          onDelete={props.onDeleteRule}
        />
      </Show>

      <Show when={props.view === 'trust'}>
        <div class="osp-perm-note">
          OpenPi runs on the durable runtime: legacy CLI <code>.ts</code> extensions are inactive.
          Project-local <code>.pi/mcp.json</code>, <code>.pi/agents/*.md</code>, and project
          settings require Workspace Trust (managed per workspace in the Customizations modal).
          Remote mobile clients cannot modify permission modes or persistent rules.
        </div>
      </Show>
    </div>
  )
}
