import { createSignal, onCleanup, onSettled } from 'solid-js'
import { useColorScheme } from '../../lib/colorScheme'
import type { CustomizationItem } from '../../lib/ipc'
import { applyThemeTokens, resetTheme } from '../../lib/themeApply'
import { AppearanceAdvancedSection } from './AppearanceAdvancedSection'
import { AppearanceChatSection } from './AppearanceChatSection'
import { AppearancePaletteSection } from './AppearancePaletteSection'
import { AppearanceSection } from './AppearanceSection'
import { SettingsPageHeader } from './SettingsPageHeader'
import { ThemesPane } from './ThemesPane'
import { useAppearancePrefs } from './useAppearancePrefs'

interface AppearancePaneProps {
  themeItems: CustomizationItem[]
  loading: boolean
  targetSectionId: string | null
  highlightedSectionId: string | null
  onBeforeApplyTheme: () => Promise<void>
  onAfterApplyTheme: () => Promise<void>
  onError: (message: string) => void
}

export function AppearancePane(props: AppearancePaneProps) {
  const scheme = useColorScheme()
  const [savedKey, setSavedKey] = createSignal<string | null>(null)
  const [activeThemeName, setActiveThemeName] = createSignal<string | null>(null)
  let savedTimer: ReturnType<typeof setTimeout> | undefined

  const markSaved = (key: string) => {
    setSavedKey(key)
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => setSavedKey(null), 1800)
  }

  onCleanup(() => {
    if (savedTimer) clearTimeout(savedTimer)
  })

  onSettled(() => {
    void window.openpi
      .getSettings()
      .then((result) => {
        const theme = (result.effective as Record<string, unknown>)?.theme
        if (typeof theme === 'string') setActiveThemeName(theme)
      })
      .catch((err) => props.onError(err instanceof Error ? err.message : String(err)))
  })

  const { appearance, saveAppearance, savePatch, resetAppearance } = useAppearancePrefs({
    onError: props.onError,
    markSaved,
  })

  const clearSchemePaletteOverrides = (targetScheme: 'dark' | 'light'): Promise<void> =>
    targetScheme === 'light'
      ? savePatch({ lightBg: '', lightFg: '', lightAccent: '' }, 'preset')
      : savePatch({ darkBg: '', darkFg: '', darkAccent: '' }, 'preset')

  const handleSelectPreset = async (preset: string) => {
    try {
      await props.onBeforeApplyTheme()
      const current = await window.openpi.getSettings()
      const nextGlobal = { ...((current.global as Record<string, unknown>) ?? {}) }

      if (preset === '__default__') {
        resetTheme()
        await clearSchemePaletteOverrides(scheme())
        delete nextGlobal.theme
        await window.openpi.saveSettings('global', nextGlobal)
        await props.onAfterApplyTheme()
        setActiveThemeName(null)
        markSaved('preset')
        return
      }

      const item = props.themeItems.find((candidate) => candidate.name === preset)
      if (!item) return
      await clearSchemePaletteOverrides(scheme())
      nextGlobal.theme = item.name
      await window.openpi.saveSettings('global', nextGlobal)
      await props.onAfterApplyTheme()
      setActiveThemeName(item.name)
      if (item.path) {
        const tokens = await window.openpi.readThemeTokens(item.path)
        if (tokens) applyThemeTokens(tokens)
      }
      markSaved('preset')
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div class="osp-root">
      <SettingsPageHeader
        title="Appearance"
        subtitle="Configure visual theme, typography, colors, chat layout, and accessibility."
      />

      <AppearanceChatSection
        value={appearance().conversationSteps}
        savedKey={savedKey()}
        highlighted={props.highlightedSectionId === 'chat'}
        onSave={(value) => saveAppearance('conversationSteps', value)}
        onReset={() => resetAppearance('conversationSteps')}
      />

      <AppearanceSection
        prefs={appearance()}
        savedKey={savedKey()}
        highlighted={props.highlightedSectionId === 'appearance'}
        onSave={saveAppearance}
        onReset={resetAppearance}
      />

      <AppearancePaletteSection
        prefs={appearance()}
        themeItems={props.themeItems}
        activeThemeName={activeThemeName()}
        savedKey={savedKey()}
        highlighted={props.highlightedSectionId === 'palette'}
        onSaveColor={(key, value) => saveAppearance(key, value)}
        onSelectPreset={(preset) => void handleSelectPreset(preset)}
      />

      <AppearanceAdvancedSection
        prefs={appearance()}
        targetSectionId={props.targetSectionId}
        highlightedSectionId={props.highlightedSectionId}
        savedKey={savedKey()}
        onSave={saveAppearance}
        onReset={resetAppearance}
      />

      <section
        class={`osp-section${props.highlightedSectionId === 'themes' ? ' is-search-highlight' : ''}`}
        data-setting-section="themes"
      >
        <h2 class="osp-section-head">Custom Themes</h2>
        <div class="osp-card osp-card-themes">
          <ThemesPane
            items={props.themeItems}
            loading={props.loading}
            embedded
            activeTheme={activeThemeName()}
            onActiveThemeChange={setActiveThemeName}
            onBeforeApply={async () => {
              await props.onBeforeApplyTheme()
              await clearSchemePaletteOverrides(scheme())
            }}
            onAfterApply={async () => {
              await props.onAfterApplyTheme()
              const result = await window.openpi.getSettings()
              const theme = (result.effective as Record<string, unknown>)?.theme
              setActiveThemeName(typeof theme === 'string' ? theme : null)
            }}
            onResetColors={() => void handleSelectPreset('__default__')}
          />
        </div>
      </section>

      <div class="osp-footer">
        Visual preferences and per-scheme color overrides are stored locally. Applying a Pi theme
        updates global settings.
      </div>
    </div>
  )
}
