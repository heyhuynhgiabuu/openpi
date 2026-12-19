import { Monitor, Moon, Sun } from '@/lib/icons'
import { For, Show } from 'solid-js'
import {
  type AppearancePreferences,
  buildCodeFontStack,
  buildTerminalFontStack,
  buildUiFontStack,
  CODE_FONT_SUGGESTIONS,
  COLOR_SCHEME_OPTIONS,
  type ColorSchemePreference,
  CONTRAST_OPTIONS,
  type ContrastPreference,
  DEFAULT_APPEARANCE_PREFERENCES,
  FONT_SIZE_OPTIONS,
  type FontSizePreference,
  TERMINAL_FONT_SUGGESTIONS,
  UI_FONT_SUGGESTIONS,
} from '../../lib/appearancePreferences'
import {
  AppearanceFontRow,
  AppearanceResetButton,
  AppearanceSavedBadge,
} from './AppearancePrimitives'

interface AppearanceSectionProps {
  prefs: AppearancePreferences
  savedKey: string | null
  highlighted?: boolean
  onSave: <K extends keyof AppearancePreferences>(key: K, value: AppearancePreferences[K]) => void
  onReset: (key: keyof AppearancePreferences) => void
}

function SchemeIcon(props: { value: ColorSchemePreference }) {
  return (
    <Show
      when={props.value === 'system'}
      fallback={
        <Show when={props.value === 'light'} fallback={<Moon size={13} />}>
          <Sun size={13} />
        </Show>
      }
    >
      <Monitor size={13} />
    </Show>
  )
}

function moveRadio<T extends string>(
  options: ReadonlyArray<{ value: T; label: string }>,
  currentValue: T,
  dir: number,
  groupEl: HTMLDivElement,
  onPick: (value: T) => void
) {
  const idx = options.findIndex((opt) => opt.value === currentValue)
  const current = idx >= 0 ? idx : 0
  const nextIdx = (current + dir + options.length) % options.length
  const next = options[nextIdx]
  if (!next) return
  onPick(next.value)
  groupEl.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIdx]?.focus()
}

export function AppearanceSection(props: AppearanceSectionProps) {
  const onSchemeKeyDown = (e: KeyboardEvent & { currentTarget: HTMLDivElement }) => {
    const dir =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0
    if (dir === 0) return
    e.preventDefault()
    moveRadio(COLOR_SCHEME_OPTIONS, props.prefs.colorScheme, dir, e.currentTarget, (v) =>
      props.onSave('colorScheme', v)
    )
  }

  const onContrastKeyDown = (e: KeyboardEvent & { currentTarget: HTMLDivElement }) => {
    const dir =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0
    if (dir === 0) return
    e.preventDefault()
    moveRadio<ContrastPreference>(
      CONTRAST_OPTIONS,
      props.prefs.contrast,
      dir,
      e.currentTarget,
      (v) => props.onSave('contrast', v)
    )
  }

  return (
    <section
      class={`osp-section${props.highlighted ? ' is-search-highlight' : ''}`}
      data-setting-section="appearance"
    >
      <h2 class="osp-section-head">Appearance</h2>
      <div class="osp-card">
        <div class="osp-row">
          <div class="osp-row-left">
            <div class="osp-row-name">
              Theme
              <AppearanceSavedBadge visible={props.savedKey === 'colorScheme'} />
            </div>
            <div class="osp-row-desc">
              Choose whether OpenPi follows the system, light, or dark interface scheme.
            </div>
          </div>
          <div class="osp-row-right">
            <AppearanceResetButton
              visible={props.prefs.colorScheme !== DEFAULT_APPEARANCE_PREFERENCES.colorScheme}
              label="Theme"
              onClick={() => props.onReset('colorScheme')}
            />
            <div
              class="osp-segmented"
              role="radiogroup"
              aria-label="Color scheme"
              onKeyDown={onSchemeKeyDown}
            >
              <For each={COLOR_SCHEME_OPTIONS}>
                {(option) => {
                  const selected = () => props.prefs.colorScheme === option.value
                  return (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={selected() ? 'true' : 'false'}
                      tabindex={selected() ? 0 : -1}
                      class={`osp-seg-btn${selected() ? ' is-active' : ''}`}
                      onClick={() => props.onSave('colorScheme', option.value)}
                    >
                      <SchemeIcon value={option.value} />
                      <span>{option.label}</span>
                    </button>
                  )
                }}
              </For>
            </div>
          </div>
        </div>

        <div class="osp-row">
          <div class="osp-row-left">
            <div class="osp-row-name">
              Contrast
              <AppearanceSavedBadge visible={props.savedKey === 'contrast'} />
            </div>
            <div class="osp-row-desc">
              Strengthen border hairlines, focus rings, and secondary text contrast.
            </div>
          </div>
          <div class="osp-row-right">
            <AppearanceResetButton
              visible={props.prefs.contrast !== DEFAULT_APPEARANCE_PREFERENCES.contrast}
              label="Contrast"
              onClick={() => props.onReset('contrast')}
            />
            <div
              class="osp-segmented"
              role="radiogroup"
              aria-label="Contrast"
              onKeyDown={onContrastKeyDown}
            >
              <For each={CONTRAST_OPTIONS}>
                {(option) => {
                  const selected = () => props.prefs.contrast === option.value
                  return (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={selected() ? 'true' : 'false'}
                      tabindex={selected() ? 0 : -1}
                      class={`osp-seg-btn${selected() ? ' is-active' : ''}`}
                      onClick={() => props.onSave('contrast', option.value)}
                    >
                      {option.label}
                    </button>
                  )
                }}
              </For>
            </div>
          </div>
        </div>

        <AppearanceFontRow
          label="UI font"
          description="Font family used throughout the interface."
          datalistId="osp-ui-fonts"
          suggestions={UI_FONT_SUGGESTIONS}
          value={props.prefs.uiFont}
          placeholder="System Sans"
          previewFont={buildUiFontStack(props.prefs.uiFont)}
          saved={props.savedKey === 'uiFont'}
          onSave={(value) => props.onSave('uiFont', value)}
          onReset={() => props.onReset('uiFont')}
        />
        <AppearanceFontRow
          label="Code font"
          description="Font family used in code blocks, diffs, and inline code."
          datalistId="osp-code-fonts"
          suggestions={CODE_FONT_SUGGESTIONS}
          value={props.prefs.codeFont}
          placeholder="System Mono"
          previewFont={buildCodeFontStack(props.prefs.codeFont)}
          saved={props.savedKey === 'codeFont'}
          onSave={(value) => props.onSave('codeFont', value)}
          onReset={() => props.onReset('codeFont')}
        />
        <AppearanceFontRow
          label="Terminal font"
          description="Font family used by xterm shells; Nerd Font symbols stay in the fallback stack."
          datalistId="osp-terminal-fonts"
          suggestions={TERMINAL_FONT_SUGGESTIONS}
          value={props.prefs.terminalFont}
          placeholder="JetBrainsMono Nerd Font Mono"
          previewFont={buildTerminalFontStack(props.prefs.terminalFont)}
          saved={props.savedKey === 'terminalFont'}
          onSave={(value) => props.onSave('terminalFont', value)}
          onReset={() => props.onReset('terminalFont')}
        />

        <div class="osp-row osp-row-last">
          <div class="osp-row-left">
            <div class="osp-row-name">
              Font size
              <AppearanceSavedBadge visible={props.savedKey === 'fontSize'} />
            </div>
            <div class="osp-row-desc">
              Base font size for conversation messages, code blocks, composer, and terminal.
            </div>
          </div>
          <div class="osp-row-right">
            <AppearanceResetButton
              visible={props.prefs.fontSize !== DEFAULT_APPEARANCE_PREFERENCES.fontSize}
              label="Font size"
              onClick={() => props.onReset('fontSize')}
            />
            <select
              class="osp-select"
              aria-label="Font size"
              value={String(props.prefs.fontSize)}
              onChange={(e) =>
                props.onSave('fontSize', Number(e.currentTarget.value) as FontSizePreference)
              }
            >
              <For each={FONT_SIZE_OPTIONS}>
                {(size) => <option value={String(size)}>{size}px</option>}
              </For>
            </select>
          </div>
        </div>
      </div>
    </section>
  )
}
