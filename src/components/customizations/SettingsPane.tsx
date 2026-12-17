import { Check, FolderOpen, Globe, RotateCcw } from '@/lib/icons'
import { createTrackedEffect, createSignal, For, onCleanup, Show } from 'solid-js'
import type { ModelInfo, PiSettings, SettingsResult, SubagentPresetInfo } from '../../lib/ipc'
import { ModelThinkingPicker, type ModelThinkingValue } from '../ui/ModelThinkingPicker'
import { SettingRow } from './SettingRow'
import {
  applySettingValue,
  clearSubagentPresetModel,
  deleteNestedValue,
  getNestedValue,
  hasNestedKey,
  setSubagentPresetModel,
  type SettingField,
} from './settingsHelpers'
import type { SettingsPaneProps } from './settingsSections'
import { SECTIONS } from './settingsSections'
import { SubagentModelsSection } from './SubagentModelsSection'

export function SettingsPane(props: SettingsPaneProps) {
  const [scope, setScope] = createSignal<'global' | 'project'>('global')
  const [result, setResult] = createSignal<SettingsResult | null>(null)
  const [models, setModels] = createSignal<ModelInfo[]>([])
  const [presets, setPresets] = createSignal<SubagentPresetInfo[]>([])
  const [loading, setLoading] = createSignal(false)
  const [savedKey, setSavedKey] = createSignal<string | null>(null)
  const [local, setLocal] = createSignal<PiSettings>({})
  let savedTimer: ReturnType<typeof setTimeout> | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null

  const load = async () => {
    setLoading(true)
    try {
      const [r, availModels, discoveredPresets] = await Promise.all([
        window.openpi.getSettings(),
        window.openpi.getModels().catch(() => [] as ModelInfo[]),
        window.openpi.listSubagentPresets?.().catch(() => [] as SubagentPresetInfo[]) ??
          Promise.resolve([] as SubagentPresetInfo[]),
      ])
      setResult(r)
      setModels(availModels)
      setPresets(discoveredPresets)
      setLocal(scope() === 'global' ? { ...r.global } : { ...r.project })
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  createTrackedEffect(() => {
    scope()
    const timer = window.setTimeout(() => {
      void load()
    }, 0)
    return () => window.clearTimeout(timer)
  })

  onCleanup(() => {
    if (saveTimer) clearTimeout(saveTimer)
    if (savedTimer) clearTimeout(savedTimer)
  })

  const scheduleSave = (key: string, next: PiSettings, targetScope: 'global' | 'project') => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(async () => {
      try {
        await window.openpi.saveSettings(targetScope, next)
        setSavedKey(key)
        if (savedTimer) clearTimeout(savedTimer)
        savedTimer = setTimeout(() => setSavedKey(null), 1800)
        const r = await window.openpi.getSettings()
        setResult(r)
      } catch (err) {
        props.onError(err instanceof Error ? err.message : String(err))
      }
    }, 400)
  }

  const setValue = (key: string, value: unknown) => {
    const targetScope = scope()
    setLocal((prev) => {
      const next = applySettingValue(prev, key, value)
      scheduleSave(key, next, targetScope)
      return next
    })
  }

  const clearValue = (key: string) => {
    const targetScope = scope()
    setLocal((prev) => {
      const next = deleteNestedValue(prev, key)
      scheduleSave(key, next, targetScope)
      return next
    })
  }

  const updateMultiple = (key: string, updater: (prev: PiSettings) => PiSettings) => {
    const targetScope = scope()
    setLocal((prev) => {
      const next = updater(prev)
      scheduleSave(key, next, targetScope)
      return next
    })
  }

  const setPresetModel = (presetKey: string, value: unknown) =>
    updateMultiple(`preset:${presetKey}`, (prev) => setSubagentPresetModel(prev, presetKey, value))

  const clearPresetModel = (presetKey: string) =>
    updateMultiple(`preset:${presetKey}`, (prev) => clearSubagentPresetModel(prev, presetKey))

  const effective = () => result()?.effective ?? {}
  const globalSettings = () => (result()?.global ?? {}) as PiSettings

  const defaultModelExplicit = () =>
    hasNestedKey(local(), 'defaultProvider') ||
    hasNestedKey(local(), 'defaultModel') ||
    hasNestedKey(local(), 'defaultThinkingLevel')

  const defaultModelValue = (): ModelThinkingValue => {
    const src = scope() === 'global' || defaultModelExplicit() ? local() : globalSettings()
    const provider = typeof src.defaultProvider === 'string' ? src.defaultProvider : ''
    const modelId = typeof src.defaultModel === 'string' ? src.defaultModel : ''
    const thinkingLevel =
      typeof src.defaultThinkingLevel === 'string' && src.defaultThinkingLevel
        ? src.defaultThinkingLevel
        : undefined
    if (!provider || !modelId) return null
    return thinkingLevel ? { provider, modelId, thinkingLevel } : { provider, modelId }
  }

  const resolve = (field: SettingField): { value: unknown; isExplicit: boolean } => {
    const explicit = hasNestedKey(local(), field.key)
    if (scope() === 'global') {
      return {
        value: explicit ? getNestedValue(local(), field.key) : field.default,
        isExplicit: explicit,
      }
    }
    const effVal = getNestedValue(effective() as PiSettings, field.key)
    return {
      value: explicit
        ? getNestedValue(local(), field.key)
        : effVal !== undefined
          ? effVal
          : field.default,
      isExplicit: explicit,
    }
  }

  const pathLabel = () =>
    scope() === 'global'
      ? (result()?.globalPath ?? '~/.pi/agent/settings.json')
      : (result()?.projectPath ?? '.pi/settings.json')

  return (
    <div class="osp-root">
      <div class="osp-topbar">
        <div class="osp-scope-row">
          <div class="osp-scope-tabs">
            <button
              type="button"
              class={`osp-scope-btn${scope() === 'global' ? ' is-active' : ''}`}
              onClick={() => setScope('global')}
            >
              <Globe size={11} />
              Global
            </button>
            <button
              type="button"
              class={`osp-scope-btn${scope() === 'project' ? ' is-active' : ''}`}
              onClick={() => setScope('project')}
              disabled={!props.hasCwd}
              title={!props.hasCwd ? 'Open a workspace to access project settings' : undefined}
            >
              <FolderOpen size={11} />
              Project
            </button>
          </div>
          <span class="osp-path">{pathLabel()}</span>
        </div>
      </div>

      <Show when={!loading() || result()} fallback={<div class="osp-loading">Loading…</div>}>
        <div class="osp-scroll">
          <Show
            when={scope() !== 'project' || props.hasCwd}
            fallback={
              <div class="osp-empty">
                Open a workspace to view and edit project-level Pi settings.
              </div>
            }
          >
            <section class="osp-section">
              <div class="osp-section-head">Model &amp; Thinking</div>
              <div
                class={`osp-row osp-row-last${scope() === 'project' && defaultModelExplicit() ? ' osp-row-override' : ''}`}
              >
                <div class="osp-row-left">
                  <div class="osp-row-name">
                    Default Model
                    <Show when={savedKey() === 'defaultModel'}>
                      <span class="osp-saved">
                        <Check size={10} />
                        saved
                      </span>
                    </Show>
                    <Show when={scope() === 'project' && defaultModelExplicit()}>
                      <span class="osp-badge-override">override</span>
                    </Show>
                  </div>
                  <div class="osp-row-desc">
                    Model and thinking level applied when starting new sessions.
                  </div>
                </div>
                <div class="osp-row-right">
                  <Show when={defaultModelExplicit()}>
                    <button
                      type="button"
                      class="osp-reset-btn"
                      onClick={() =>
                        updateMultiple('defaultModel', (prev) => {
                          let next = deleteNestedValue(prev, 'defaultProvider')
                          next = deleteNestedValue(next, 'defaultModel')
                          return deleteNestedValue(next, 'defaultThinkingLevel')
                        })
                      }
                      title={
                        scope() === 'global' ? 'Reset to Pi default' : 'Remove project override'
                      }
                    >
                      <RotateCcw size={11} />
                    </button>
                  </Show>
                  <ModelThinkingPicker
                    value={defaultModelValue()}
                    models={models()}
                    placeholder="Auto (first available)"
                    ariaLabel="Default model and thinking level"
                    onChange={(picked) => {
                      if (!picked || picked === 'inherit') return
                      updateMultiple('defaultModel', (prev) => {
                        let next = applySettingValue(prev, 'defaultProvider', picked.provider)
                        next = applySettingValue(next, 'defaultModel', picked.modelId)
                        return applySettingValue(next, 'defaultThinkingLevel', picked.thinkingLevel)
                      })
                    }}
                  />
                </div>
              </div>
            </section>

            <SubagentModelsSection
              scope={scope()}
              local={local()}
              globalSettings={globalSettings()}
              models={models()}
              presets={presets()}
              savedKey={savedKey()}
              onSetDefaultModel={(v) => setValue('subagents.defaultModel', v)}
              onClearDefaultModel={() => clearValue('subagents.defaultModel')}
              onSetPresetModel={setPresetModel}
              onClearPresetModel={clearPresetModel}
            />

            <For each={SECTIONS}>
              {(section) => (
                <section class="osp-section">
                  <div class="osp-section-head">{section.label}</div>
                  <For each={section.fields}>
                    {(field, i) => {
                      const resolved = () => resolve(field)
                      return (
                        <SettingRow
                          field={field}
                          value={resolved().value}
                          isExplicit={resolved().isExplicit}
                          scope={scope()}
                          isLast={i() === section.fields.length - 1}
                          savedKey={savedKey()}
                          onChange={(v) => setValue(field.key, v)}
                          onReset={() => clearValue(field.key)}
                        />
                      )
                    }}
                  </For>
                </section>
              )}
            </For>
          </Show>
        </div>
      </Show>

      <div class="osp-footer">
        <code>{pathLabel()}</code> — edit directly for advanced options not listed above.
      </div>
    </div>
  )
}
