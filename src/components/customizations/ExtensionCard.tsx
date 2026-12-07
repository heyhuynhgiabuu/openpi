import { Check, Copy, FolderOpen } from 'lucide-solid'
import { createSignal, Show } from 'solid-js'
import type { CustomizationItem } from '../../lib/ipc'

function shortenPath(value: string | null | undefined): string {
  if (!value) return 'No path available'
  return value.replace(/^\/Users\/[^/]+\//, '~/')
}

function copyTarget(item: CustomizationItem): string | null {
  return item.path ?? item.packageSource ?? item.source ?? null
}

function formatModifiedAt(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

interface StatusMeta {
  active: boolean
  label: string
  title: string
}

function statusMeta(item: CustomizationItem): StatusMeta {
  if (item.durableStatus === 'inactive') {
    return {
      active: false,
      label: 'Inactive (durable)',
      title: item.warning ?? 'Inactive on the durable runtime',
    }
  }
  if (item.durableStatus === 'partial') {
    return {
      active: false,
      label: 'Partial (durable)',
      title: item.warning ?? 'Partially active on the durable runtime',
    }
  }
  if (item.enabled) {
    return { active: true, label: 'Active', title: 'Loaded by Pi' }
  }
  return {
    active: false,
    label: 'Inactive',
    title: item.warning ?? 'Not loaded — enable workspace trust to activate',
  }
}

export function ExtensionCard(props: { item: CustomizationItem }) {
  const [copied, setCopied] = createSignal(false)
  const displayPath = () => copyTarget(props.item)
  const status = () => statusMeta(props.item)

  const copyPath = () => {
    const value = displayPath()
    if (!value) return
    void navigator.clipboard.writeText(value).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <article class="extension-card">
      <div class="extension-card-body">
        <div class="extension-card-title-row">
          <h3>{props.item.name}</h3>
          <div class="resource-provenance-chips">
            <span
              class={`resource-active-chip${status().active ? ' is-active' : ' is-inactive'}`}
              title={status().title}
            >
              {status().label}
            </span>
            <span class={`resource-risk-chip risk-${props.item.riskLevel ?? 'low'}`}>
              {props.item.riskLevel ?? 'low'} risk
            </span>
            <span class="resource-scope-chip">{props.item.scope}</span>
          </div>
          <button
            type="button"
            class={`extension-copy-btn${copied() ? ' is-copied' : ''}`}
            onClick={copyPath}
            title="Copy extension path"
            aria-label={`Copy ${props.item.name} extension path`}
          >
            <Show when={copied()} fallback={<Copy size={13} />}>
              <Check size={13} />
            </Show>
          </button>
        </div>

        <p class="extension-card-description">
          {props.item.description ||
            'TypeScript extension module that can register tools, commands, event hooks, and custom UI.'}
        </p>

        <Show when={props.item.warning}>
          {(warning) => <p class="extension-card-warning">{warning()}</p>}
        </Show>

        <div class="extension-card-path" title={displayPath() ?? undefined}>
          <FolderOpen size={13} />
          <span>{shortenPath(displayPath())}</span>
        </div>
        <Show when={formatModifiedAt(props.item.lastModifiedAt)}>
          {(modified) => <div class="resource-modified">Modified {modified()}</div>}
        </Show>
      </div>
    </article>
  )
}
