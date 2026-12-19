import { Show } from 'solid-js'
import { DefaultModelSection } from './DefaultModelSection'
import { OrchestratorSettingsSection } from './OrchestratorSettingsSection'
import { PiScopeBar } from './PiScopeBar'
import { applySettingValue, deleteNestedValue } from './settingsHelpers'
import { SettingsPageHeader } from './SettingsPageHeader'
import { SubagentModelsSection } from './SubagentModelsSection'
import type { PiSettingsState } from './usePiSettingsState'

interface ModelsPaneProps {
  hasCwd: boolean
  piSettings: PiSettingsState
  highlightedSectionId: string | null
}

export function ModelsPane(props: ModelsPaneProps) {
  const s = () => props.piSettings

  return (
    <div class="osp-root">
      <SettingsPageHeader
        title="Models"
        subtitle="Choose default models for conversations, Orchestrator mode, and subagents."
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
              Open a workspace to view and edit project-level model settings.
            </div>
          }
        >
          <DefaultModelSection
            scope={s().scope()}
            local={s().local()}
            globalSettings={s().globalSettings()}
            models={s().models()}
            savedKey={s().savedKey()}
            highlighted={props.highlightedSectionId === 'default-model'}
            onPick={(picked) =>
              s().updateMultiple('defaultModel', (prev) => {
                let next = applySettingValue(prev, 'defaultProvider', picked.provider)
                next = applySettingValue(next, 'defaultModel', picked.modelId)
                return applySettingValue(next, 'defaultThinkingLevel', picked.thinkingLevel)
              })
            }
            onReset={() =>
              s().updateMultiple('defaultModel', (prev) => {
                let next = deleteNestedValue(prev, 'defaultProvider')
                next = deleteNestedValue(next, 'defaultModel')
                return deleteNestedValue(next, 'defaultThinkingLevel')
              })
            }
          />

          <OrchestratorSettingsSection
            scope={s().scope()}
            local={s().local()}
            globalSettings={s().globalSettings()}
            models={s().models()}
            savedKey={s().savedKey()}
            highlighted={props.highlightedSectionId === 'orchestrator'}
            onSetValue={s().setValue}
            onClearValue={s().clearValue}
          />

          <SubagentModelsSection
            scope={s().scope()}
            local={s().local()}
            globalSettings={s().globalSettings()}
            models={s().models()}
            presets={s().presets()}
            savedKey={s().savedKey()}
            highlighted={props.highlightedSectionId === 'subagents'}
            onSetDefaultModel={(v) => s().setValue('subagents.defaultModel', v)}
            onClearDefaultModel={() => s().clearValue('subagents.defaultModel')}
            onSetPresetModel={s().setPresetModel}
            onClearPresetModel={s().clearPresetModel}
          />
        </Show>
      </Show>

      <div class="osp-footer">
        <code>{s().pathLabel()}</code> — edit directly for advanced options not listed above.
      </div>
    </div>
  )
}
