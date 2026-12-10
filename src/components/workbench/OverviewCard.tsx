import { Check, MoreVertical } from '@/lib/icons'
import { createSignal, createTrackedEffect, For, onSettled, Show } from 'solid-js'
import type { OpenPiSubagentNode } from '../../lib/ipc'
import {
  DEFAULT_OVERVIEW_SECTIONS,
  OVERVIEW_SECTION_ITEMS,
  type OverviewSectionKey,
  type OverviewSectionsVisibility,
  RightPanelOverview,
} from './RightPanelOverview'

const OVERVIEW_SECTIONS_PREF_KEY = 'overview_sections'

export interface OverviewCardProps {
  changeCount: number | null
  reviewChangeCount: number
  subagents: readonly OpenPiSubagentNode[]
  onOpenReview: () => void
  onOpenFiles: () => void
  onOpenChanges: () => void
  onOpenHistory: () => void
  onOpenFileSearch: () => void
  onOpenTerminal?: () => void
  onOpenSideQuestion?: () => void
  onOpenSubagent: (childConversationId: number) => void
}

function parseSavedSections(raw: string | null): OverviewSectionsVisibility {
  if (!raw) return { ...DEFAULT_OVERVIEW_SECTIONS }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_OVERVIEW_SECTIONS }
    const record = parsed as Record<string, unknown>
    const next: OverviewSectionsVisibility = { ...DEFAULT_OVERVIEW_SECTIONS }
    for (const item of OVERVIEW_SECTION_ITEMS) {
      if (typeof record[item.key] === 'boolean') next[item.key] = record[item.key] as boolean
    }
    return next
  } catch {
    return { ...DEFAULT_OVERVIEW_SECTIONS }
  }
}

function loadLocalSections(): OverviewSectionsVisibility {
  try {
    return parseSavedSections(localStorage.getItem(OVERVIEW_SECTIONS_PREF_KEY))
  } catch {
    return { ...DEFAULT_OVERVIEW_SECTIONS }
  }
}

export function OverviewCard(props: OverviewCardProps) {
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [sections, setSections] = createSignal<OverviewSectionsVisibility>(loadLocalSections())
  let menuWrapRef: HTMLDivElement | undefined

  onSettled(() => {
    const loadPref = window.openpi?.getPref?.(OVERVIEW_SECTIONS_PREF_KEY)
    if (!loadPref) return
    let active = true
    void loadPref
      .then((raw) => {
        if (active && raw) setSections(parseSavedSections(raw))
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  })

  createTrackedEffect(() => {
    if (!menuOpen()) return
    const onPointerDown = (event: PointerEvent) => {
      if (menuWrapRef && !menuWrapRef.contains(event.target as Node)) setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        if (document.querySelector('[role="dialog"], .customizations-modal')) return
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  })

  const toggleSection = (key: OverviewSectionKey) => {
    const next: OverviewSectionsVisibility = { ...sections(), [key]: !sections()[key] }
    setSections(next)
    const serialized = JSON.stringify(next)
    if (window.openpi?.setPref) {
      void window.openpi.setPref(OVERVIEW_SECTIONS_PREF_KEY, serialized).catch(() => undefined)
    } else {
      try {
        localStorage.setItem(OVERVIEW_SECTIONS_PREF_KEY, serialized)
      } catch {
        // ignore storage errors
      }
    }
  }

  return (
    <div class="overview-inline-slot">
      <aside class="overview-float-card" aria-label="Overview Panel">
        <div class="overview-float-header">
          <span class="overview-float-title">Overview</span>
          <div class="overview-customize-wrap" ref={menuWrapRef}>
            <button
              type="button"
              class={`overview-float-close${menuOpen() ? ' is-active' : ''}`}
              aria-label="Customize Overview sections"
              title="Customize Sections"
              aria-haspopup="menu"
              aria-expanded={menuOpen() ? 'true' : 'false'}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <MoreVertical size={13} />
            </button>
            <Show when={menuOpen()}>
              <div class="overview-customize-menu" role="menu" aria-label="Customize Sections">
                <div class="overview-customize-header">Customize Sections</div>
                <For each={OVERVIEW_SECTION_ITEMS}>
                  {(item) => (
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={sections()[item.key] ? 'true' : 'false'}
                      class="overview-customize-item"
                      onClick={() => toggleSection(item.key)}
                    >
                      <span>{item.label}</span>
                      <span class="overview-customize-check" aria-hidden="true">
                        <Show when={sections()[item.key]}>
                          <Check size={12} />
                        </Show>
                      </span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </div>

        <RightPanelOverview
          changeCount={props.changeCount}
          reviewChangeCount={props.reviewChangeCount}
          subagents={props.subagents}
          visibleSections={sections()}
          onOpenReview={props.onOpenReview}
          onOpenFiles={props.onOpenFiles}
          onOpenChanges={props.onOpenChanges}
          onOpenHistory={props.onOpenHistory}
          onOpenFileSearch={props.onOpenFileSearch}
          onOpenTerminal={props.onOpenTerminal}
          onOpenSideQuestion={props.onOpenSideQuestion}
          onOpenSubagent={props.onOpenSubagent}
        />
      </aside>
    </div>
  )
}
