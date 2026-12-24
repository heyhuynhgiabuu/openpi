import { Trash2 } from '@/lib/icons'
import { createSignal, For, Show } from 'solid-js'
import {
  permissionRuleActionSchema,
  type AddPermissionRuleInput,
  type PermissionRule,
  type PermissionRuleAction,
  type PermissionRuleCategory,
  type PermissionScope,
} from '../../lib/permissionTypes'

export interface PermissionsRuleCategoryListProps {
  title: string
  description: string
  placeholder: string
  category: PermissionRuleCategory
  scope: PermissionScope
  actions: readonly PermissionRuleAction[]
  rules: readonly PermissionRule[]
  disabled?: boolean
  onAdd: (input: AddPermissionRuleInput) => Promise<boolean>
  onDelete: (id: string) => Promise<void>
}

export function PermissionsRuleCategoryList(props: PermissionsRuleCategoryListProps) {
  const [action, setAction] = createSignal<PermissionRuleAction>(props.actions[0] ?? 'allow')
  const [pattern, setPattern] = createSignal('')
  const [submitting, setSubmitting] = createSignal(false)

  const filtered = () =>
    props.rules.filter((r) => r.scope === props.scope && r.category === props.category)

  const submit = () => {
    const trimmed = pattern().trim()
    if (props.disabled || !trimmed || submitting()) return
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
          disabled={props.disabled}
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
          disabled={props.disabled}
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
          disabled={props.disabled || !pattern().trim() || submitting()}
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
                  disabled={props.disabled}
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
