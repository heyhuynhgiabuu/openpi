import { Check, ChevronDown, ChevronRight, RotateCcw } from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import {
  type AppearancePreferences,
  DEFAULT_SCHEME_HEX,
  sanitizeHexColor,
} from '../../lib/appearancePreferences'
import { useColorScheme } from '../../lib/colorScheme'
import type { CustomizationItem } from '../../lib/ipc'
import { AppearanceCodePreview } from './AppearanceCodePreview'

interface AppearancePaletteSectionProps {
  prefs: AppearancePreferences
  themeItems: CustomizationItem[]
  activeThemeName: string | null
  paletteVersion?: number
  savedKey: string | null
  highlighted?: boolean
  onSaveColor: (
    key: 'darkBg' | 'darkFg' | 'darkAccent' | 'lightBg' | 'lightFg' | 'lightAccent',
    value: string
  ) => void
  onSelectPreset: (preset: string) => void
}

function ColorRow(props: {
  label: string
  description: string
  value: string
  fallbackHex: string
  saved: boolean
  onCommit: (hex: string) => void
  onReset: () => void
}) {
  const effectiveHex = () => sanitizeHexColor(props.value) || props.fallbackHex
  const [draft, setDraft] = createSignal<string | null>(null)
  let editing = false
  const displayValue = () => draft() ?? effectiveHex()

  const commitText = (raw: string) => {
    const wasEditing = editing
    editing = false
    setDraft(null)
    if (!wasEditing) return
    const normalized = sanitizeHexColor(raw)
    if (normalized && normalized !== sanitizeHexColor(props.value)) {
      props.onCommit(normalized)
    }
  }

  return (
    <div class="osp-row">
      <div class="osp-row-left">
        <div class="osp-row-name">
          {props.label}
          <Show when={props.saved}>
            <span class="osp-saved">
              <Check size={10} /> saved
            </span>
          </Show>
        </div>
        <div class="osp-row-desc">{props.description}</div>
      </div>
      <div class="osp-row-right">
        <Show when={props.value !== ''}>
          <button
            class="osp-reset-btn"
            type="button"
            onClick={() => {
              editing = false
              setDraft(null)
              props.onReset()
            }}
            title="Reset to default"
            aria-label={`Reset ${props.label}`}
          >
            <RotateCcw size={11} />
          </button>
        </Show>
        <div class="osp-color-control">
          <input
            type="color"
            class="osp-color-swatch"
            aria-label={`${props.label} color picker`}
            value={effectiveHex()}
            onInput={(e) => {
              editing = false
              setDraft(null)
              props.onCommit(e.currentTarget.value)
            }}
          />
          <input
            type="text"
            class="osp-input osp-hex-input"
            aria-label={`${props.label} hex`}
            value={displayValue()}
            placeholder={props.fallbackHex}
            onInput={(e) => {
              editing = true
              setDraft(e.currentTarget.value)
            }}
            onBlur={(e) => commitText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                commitText(e.currentTarget.value)
              }
              if (e.key === 'Escape' && editing) {
                e.preventDefault()
                e.stopPropagation()
                editing = false
                setDraft(null)
              }
            }}
          />
        </div>
      </div>
    </div>
  )
}

export function AppearancePaletteSection(props: AppearancePaletteSectionProps) {
  const scheme = useColorScheme()
  const [previewOpen, setPreviewOpen] = createSignal(false)

  const heading = createMemo(() => (scheme() === 'light' ? 'Light Theme' : 'Dark Theme'))
  const keys = createMemo(() =>
    scheme() === 'light'
      ? { bg: 'lightBg' as const, fg: 'lightFg' as const, accent: 'lightAccent' as const }
      : { bg: 'darkBg' as const, fg: 'darkFg' as const, accent: 'darkAccent' as const }
  )
  const bgVal = createMemo(() => props.prefs[keys().bg])
  const fgVal = createMemo(() => props.prefs[keys().fg])
  const accentVal = createMemo(() => props.prefs[keys().accent])
  const defaults = createMemo(() => {
    const base = DEFAULT_SCHEME_HEX[scheme()]
    void props.activeThemeName
    void props.paletteVersion
    // Re-read underlying tokens after manual overrides are cleared.
    void bgVal()
    void fgVal()
    void accentVal()
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return base
    const rootStyle = document.documentElement.style
    const cs = getComputedStyle(document.documentElement)
    return {
      bg:
        sanitizeHexColor(rootStyle.getPropertyValue('--canvas')) ||
        sanitizeHexColor(cs.getPropertyValue('--canvas')) ||
        base.bg,
      fg:
        sanitizeHexColor(rootStyle.getPropertyValue('--ink')) ||
        sanitizeHexColor(cs.getPropertyValue('--ink')) ||
        base.fg,
      accent:
        sanitizeHexColor(rootStyle.getPropertyValue('--accent')) ||
        sanitizeHexColor(cs.getPropertyValue('--accent')) ||
        base.accent,
    }
  })
  const hasCustomOverrides = createMemo(() => Boolean(bgVal() || fgVal() || accentVal()))
  const presetValue = createMemo(() => {
    if (hasCustomOverrides()) return '__custom__'
    if (
      props.activeThemeName &&
      props.themeItems.some((item) => item.name === props.activeThemeName)
    ) {
      return props.activeThemeName
    }
    return '__default__'
  })

  return (
    <section
      class={`osp-section${props.highlighted ? ' is-search-highlight' : ''}`}
      data-setting-section="palette"
    >
      <h2 class="osp-section-head">{heading()}</h2>
      <div class="osp-card">
        <div class="osp-row">
          <div class="osp-row-left">
            <div class="osp-row-name">
              Preset
              <Show when={props.savedKey === 'preset'}>
                <span class="osp-saved">
                  <Check size={10} /> saved
                </span>
              </Show>
            </div>
            <div class="osp-row-desc">
              Switch between the default {scheme()} palette or an installed Pi theme.
            </div>
          </div>
          <div class="osp-row-right">
            <select
              class="osp-select"
              aria-label="Theme preset"
              value={presetValue()}
              onChange={(e) => {
                const value = e.currentTarget.value
                if (value !== '__custom__') props.onSelectPreset(value)
              }}
            >
              <option value="__default__">
                {scheme() === 'light' ? 'Default Light' : 'Default Dark'}
              </option>
              <For each={props.themeItems}>
                {(item) => <option value={item.name}>{item.name}</option>}
              </For>
              <Show when={hasCustomOverrides()}>
                <option value="__custom__">Custom</option>
              </Show>
            </select>
          </div>
        </div>

        <ColorRow
          label="Background"
          description={`Base canvas color; tonal surfaces derive automatically for ${scheme()} mode.`}
          value={bgVal()}
          fallbackHex={defaults().bg}
          saved={props.savedKey === keys().bg}
          onCommit={(hex) => props.onSaveColor(keys().bg, hex)}
          onReset={() => props.onSaveColor(keys().bg, '')}
        />
        <ColorRow
          label="Foreground"
          description="Primary text ink; secondary text tones derive against Background."
          value={fgVal()}
          fallbackHex={defaults().fg}
          saved={props.savedKey === keys().fg}
          onCommit={(hex) => props.onSaveColor(keys().fg, hex)}
          onReset={() => props.onSaveColor(keys().fg, '')}
        />
        <ColorRow
          label="Accent"
          description="Highlight color for form controls, syntax keywords, and search matches."
          value={accentVal()}
          fallbackHex={defaults().accent}
          saved={props.savedKey === keys().accent}
          onCommit={(hex) => props.onSaveColor(keys().accent, hex)}
          onReset={() => props.onSaveColor(keys().accent, '')}
        />

        <div class="osp-row osp-row-last osp-preview-toggle-row">
          <button
            type="button"
            class="osp-inline-toggle"
            aria-expanded={previewOpen() ? 'true' : 'false'}
            onClick={() => setPreviewOpen((open) => !open)}
          >
            <span>Code Preview</span>
            <Show when={previewOpen()} fallback={<ChevronRight size={13} />}>
              <ChevronDown size={13} />
            </Show>
          </button>
        </div>
        <Show when={previewOpen()}>
          <AppearanceCodePreview />
        </Show>
      </div>
    </section>
  )
}
