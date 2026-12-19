import { For, Show } from 'solid-js'
import { PiScopeBar } from './PiScopeBar'
import { SettingRow } from './SettingRow'
import type { SettingSection } from './settingsHelpers'
import { SettingsPageHeader } from './SettingsPageHeader'
import { SECTIONS } from './settingsSections'
import type { PiSettingsState } from './usePiSettingsState'

interface RuntimePaneProps {
  hasCwd: boolean
  piSettings: PiSettingsState
  highlightedSectionId: string | null
}

const PRIMARY_ORDER = [
  'tools',
  'projectTrust',
  'delivery',
  'compaction',
  'retry',
  'shell',
  'sessions',
  'resources',
] as const

const CLI_IDS: ReadonlySet<string> = new Set(['ui', 'terminal'])

function orderSections(ids: readonly string[]): SettingSection[] {
  const byId = new Map(SECTIONS.map((section) => [section.id, section]))
  return ids.flatMap((id) => {
    const found = byId.get(id)
    return found ? [found] : []
  })
}

export function RuntimePane(props: RuntimePaneProps) {
  const s = () => props.piSettings
  const primarySections = () => orderSections(PRIMARY_ORDER)
  const cliSections = () => SECTIONS.filter((section) => CLI_IDS.has(section.id))

  const renderSection = (section: SettingSection) => (
    <section
      class={`osp-section${props.highlightedSectionId === section.id ? ' is-search-highlight' : ''}`}
      data-setting-section={section.id}
    >
      <h2 class="osp-section-head">{section.label}</h2>
      <div class="osp-card">
        <For each={section.fields}>
          {(field, i) => {
            const resolved = () => s().resolve(field)
            return (
              <SettingRow
                field={field}
                value={resolved().value}
                isExplicit={resolved().isExplicit}
                scope={s().scope()}
                isLast={i() === section.fields.length - 1}
                savedKey={s().savedKey()}
                onChange={(v) => s().setValue(field.key, v)}
                onReset={() => s().clearValue(field.key)}
              />
            )
          }}
        </For>
      </div>
    </section>
  )

  return (
    <div class="osp-root">
      <SettingsPageHeader
        title="Runtime"
        subtitle="Configure tools, compaction, retries, shell, and Pi CLI behavior."
      >
        <PiScopeBar
          scope={s().scope()}
          hasCwd={props.hasCwd}
          pathLabel={s().pathLabel()}
          onScopeChange={s().setScope}
        />
      </SettingsPageHeader>

      <Show
        when={s().loadedScope() === s().scope() && Boolean(s().result())}
        fallback={<div class="osp-loading">Loading…</div>}
      >
        <Show
          when={s().scope() !== 'project' || props.hasCwd}
          fallback={
            <div class="osp-empty">
              Open a workspace to view and edit project-level Pi runtime settings.
            </div>
          }
        >
          <For each={primarySections()}>{renderSection}</For>
          <div class="osp-group-divider">Pi CLI &amp; Terminal</div>
          <For each={cliSections()}>{renderSection}</For>
        </Show>
      </Show>

      <div class="osp-footer">
        <code>{s().pathLabel()}</code> — edit directly for advanced options not listed above.
      </div>
    </div>
  )
}
