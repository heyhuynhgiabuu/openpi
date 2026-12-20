import type { ContrastPreference } from './appearanceTypes'
import { restoreThemeFromStorage } from './themeApply'

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i
const BARE_HEX_RE = /^[0-9a-f]{6}$/i

const appliedPaletteVars = new Set<string>()

export function sanitizeHexColor(value: string | null): string {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return ''
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toLowerCase()
  if (BARE_HEX_RE.test(trimmed)) return `#${trimmed.toLowerCase()}`
  return ''
}

export interface PaletteOverrides {
  bg: string
  fg: string
  accent: string
}

export function buildPaletteVars(
  scheme: 'dark' | 'light',
  contrast: ContrastPreference,
  palette: PaletteOverrides
): Record<string, string> {
  const desired: Record<string, string> = {}
  const bg = sanitizeHexColor(palette.bg)
  const fg = sanitizeHexColor(palette.fg)
  const accent = sanitizeHexColor(palette.accent)

  // Ensure Strong contrast wins over inline Pi theme tokens when active.
  if (contrast === 'strong') {
    if (scheme === 'dark') {
      desired['--hairline'] = '#3b3b44'
      desired['--hairline-soft'] = '#2e2e36'
      desired['--hairline-strong'] = '#5a5a66'
      desired['--graphite'] = '#d8d2ca'
      desired['--mute'] = '#b5b0aa'
      desired['--stone'] = '#9e9993'
      desired['--ash'] = '#8a857f'
    } else {
      desired['--hairline'] = '#b5aca0'
      desired['--hairline-soft'] = '#c9c1b5'
      desired['--hairline-strong'] = '#877e72'
      desired['--graphite'] = '#36302a'
      desired['--mute'] = '#474038'
      desired['--stone'] = '#5c544b'
      desired['--ash'] = '#665e55'
    }
  }

  if (bg) {
    desired['--canvas'] = bg
    if (scheme === 'dark') {
      desired['--canvas-warm'] = `color-mix(in oklab, ${bg} 96%, white)`
      desired['--surface-soft'] = `color-mix(in oklab, ${bg} 92%, white)`
      desired['--surface-card'] = `color-mix(in oklab, ${bg} 86%, white)`
      desired['--surface-raised'] = `color-mix(in oklab, ${bg} 79%, white)`
      desired['--surface-inset'] = `color-mix(in oklab, ${bg} 80%, black)`
      desired['--scrim'] = `color-mix(in oklab, ${bg} 90%, black)`
      desired['--footer'] = `color-mix(in oklab, ${bg} 86%, black)`
    } else {
      desired['--canvas-warm'] = `color-mix(in oklab, ${bg} 96%, black)`
      desired['--surface-soft'] = `color-mix(in oklab, ${bg} 62%, white)`
      desired['--surface-card'] = `color-mix(in oklab, ${bg} 95%, black)`
      desired['--surface-raised'] = `color-mix(in oklab, ${bg} 90%, black)`
      desired['--surface-inset'] = `color-mix(in oklab, ${bg} 28%, white)`
      desired['--scrim'] = `color-mix(in oklab, ${bg} 45%, white)`
      desired['--footer'] = `color-mix(in oklab, ${bg} 98%, black)`
    }
  }

  if (fg) {
    const softPct = contrast === 'strong' ? 94 : 88
    const graphitePct = contrast === 'strong' ? 84 : 74
    const mutePct = contrast === 'strong' ? 72 : 56
    desired['--ink'] = fg
    desired['--ink-soft'] = `color-mix(in oklab, ${fg} ${softPct}%, var(--canvas))`
    desired['--graphite'] = `color-mix(in oklab, ${fg} ${graphitePct}%, var(--canvas))`
    desired['--mute'] = `color-mix(in oklab, ${fg} ${mutePct}%, var(--canvas))`
  }

  if (accent) {
    desired['--accent'] = accent
    desired['--shiki-token-keyword'] = accent
  }

  return desired
}

export function applyAppearancePaletteOverrides(
  scheme: 'dark' | 'light',
  contrast: ContrastPreference,
  palette: PaletteOverrides
): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const desired = buildPaletteVars(scheme, contrast, palette)

  let removedAny = false
  for (const name of appliedPaletteVars) {
    if (!(name in desired)) {
      root.style.removeProperty(name)
      removedAny = true
    }
  }
  if (removedAny) {
    // Re-apply any underlying Pi JSON theme vars before layering remaining overrides.
    restoreThemeFromStorage()
  }

  appliedPaletteVars.clear()
  for (const [name, value] of Object.entries(desired)) {
    root.style.setProperty(name, value)
    appliedPaletteVars.add(name)
  }
}

export function clearAppliedPaletteTracking(): void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement
    for (const name of appliedPaletteVars) {
      root.style.removeProperty(name)
    }
  }
  appliedPaletteVars.clear()
}
