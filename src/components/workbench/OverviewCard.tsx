import { Check, MoreVertical, X } from '@/lib/icons'
import { createMemo, createSignal, createTrackedEffect, For, onSettled, Show } from 'solid-js'
import type { OpenPiSubagentNode, TodoListFile } from '../../lib/ipc'
import {
  DEFAULT_OVERVIEW_SECTIONS,
  OVERVIEW_SECTION_ITEMS,
  type OverviewSectionKey,
  type OverviewSectionsVisibility,
  parseSavedOverviewSections,
} from '../../lib/overviewSections'
import { OPEN_DIALOG_SELECTOR } from '../../lib/overlayState'
import { deriveOverviewSessionSummary } from '../../lib/overviewSessionSummary'
import type { Message } from '../../types/session'
import { RightPanelOverview } from './RightPanelOverview'

const OVERVIEW_SECTIONS_PREF_KEY = 'overview_sections'

export interface OverviewCardProps {
  activeRootConversationId?: number | null
  changeCount: number | null
  reviewChangeCount: number
  subagents: readonly OpenPiSubagentNode[]
  todoFiles?: TodoListFile[]
  isStreaming?: boolean
  messages?: readonly Message[]
  cwd?: string
  onOpenReview: () => void
  onOpenFiles: () => void
  onOpenChanges: () => void
  onOpenHistory: () => void
  onOpenFileSearch: () => void
  onOpenTerminal?: () => void
  onOpenBrowser?: () => void
  onOpenSideQuestion?: () => void
  onOpenSubagent: (childConversationId: number) => void
  onOpenFile?: (relPath: string) => void
  onOpenExternal?: (url: string) => void
  onClose?: () => void
}

function loadLocalSections(): OverviewSectionsVisibility {
  try {
    return parseSavedOverviewSections(localStorage.getItem(OVERVIEW_SECTIONS_PREF_KEY))
  } catch {
    return { ...DEFAULT_OVERVIEW_SECTIONS }
  }
}

export function OverviewCard(props: OverviewCardProps) {
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [sections, setSections] = createSignal<OverviewSectionsVisibility>(loadLocalSections())
  let menuWrapRef: HTMLDivElement | undefined
  const dirtyKeys = new Set<OverviewSectionKey>()
  const sessionSummary = createMemo(() =>
    deriveOverviewSessionSummary(props.messages ?? [], props.cwd ?? '')
  )

  onSettled(() => {
    const loadPref = window.openpi?.getPref?.(OVERVIEW_SECTIONS_PREF_KEY)
    if (!loadPref) return
    let active = true
    void loadPref
      .then((raw) => {
        if (!active || !raw) return
        const loaded = parseSavedOverviewSections(raw)
        setSections((prev) => {
          const merged: OverviewSectionsVisibility = { ...loaded }
          for (const key of dirtyKeys) merged[key] = prev[key]
          return merged
        })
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
        if (document.querySelector(OPEN_DIALOG_SELECTOR)) return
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
    dirtyKeys.add(key)
    const next: OverviewSectionsVisibility = { ...sections(), [key]: !sections()[key] }
    setSections(next)
    const serialized = JSON.stringify(next)
    try {
      localStorage.setItem(OVERVIEW_SECTIONS_PREF_KEY, serialized)
    } catch {
      // ignore storage errors
    }
    if (window.openpi?.setPref) {
      void window.openpi.setPref(OVERVIEW_SECTIONS_PREF_KEY, serialized).catch(() => undefined)
    }
  }

  return (
    <div class="overview-inline-slot">
      <aside
        class="overview-float-card"
        aria-label="Overview Panel"
        tabindex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !menuOpen() && props.onClose) {
            event.preventDefault()
            event.stopPropagation()
            props.onClose()
          }
        }}
      >
        <div class="overview-float-header">
          <span class="overview-float-title">Overview</span>
          <div class="overview-float-actions">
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
            <Show when={props.onClose}>
              {(close) => (
                <button
                  type="button"
                  class="overview-float-close"
                  aria-label="Close Overview panel"
                  title="Close Overview"
                  onClick={() => close()()}
                >
                  <X size={13} />
                </button>
              )}
            </Show>
          </div>
        </div>

        <RightPanelOverview
          activeRootConversationId={props.activeRootConversationId}
          changeCount={props.changeCount}
          reviewChangeCount={props.reviewChangeCount}
          subagents={props.subagents}
          todoFiles={props.todoFiles}
          isStreaming={props.isStreaming}
          sessionSummary={sessionSummary()}
          visibleSections={sections()}
          onOpenReview={props.onOpenReview}
          onOpenFiles={props.onOpenFiles}
          onOpenChanges={props.onOpenChanges}
          onOpenHistory={props.onOpenHistory}
          onOpenFileSearch={props.onOpenFileSearch}
          onOpenTerminal={props.onOpenTerminal}
          onOpenBrowser={props.onOpenBrowser}
          onOpenSideQuestion={props.onOpenSideQuestion}
          onOpenSubagent={props.onOpenSubagent}
          onOpenFile={props.onOpenFile}
          onOpenExternal={props.onOpenExternal}
        />
      </aside>
    </div>
  )
}
