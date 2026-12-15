import { House, Plus } from '@/lib/icons'
import { createTrackedEffect, For, onCleanup, Show } from 'solid-js'
import type { PrimarySessionTab, PrimarySurface } from '../hooks/usePrimaryTabs'
import { KEYBINDING_CONFIG } from '../lib/keybindingConfig'
import { formatKeyLabel } from '../lib/keybindings'
import { SessionActivityDot, SessionUnreadDot } from './sidebar/SessionActivityDot'

export interface TopBarSessionTabsProps {
  tabs: PrimarySessionTab[]
  activeSurface: PrimarySurface
  editing: boolean
  draft: string
  onInputRef: (el: HTMLInputElement) => void
  onDraftChange: (value: string) => void
  onCommitEdit: () => void
  onCancelEdit: () => void
  onStartEdit: () => void
  onSelectHome: () => void
  onSelectSession: (path: string) => void
  onCloseTab: (path: string) => void
  onNewSession: () => void
}

export function TopBarSessionTabs(props: TopBarSessionTabsProps) {
  const tabElements = new Map<string, HTMLElement>()
  const isHomeActive = () => props.activeSurface.type === 'home'
  const activeKey = () => (props.activeSurface.type === 'home' ? 'home' : props.activeSurface.path)

  createTrackedEffect(() => {
    const key = activeKey()
    tabElements.get(key)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  })

  onCleanup(() => tabElements.clear())

  return (
    <nav class="topbar-tabs-nav" aria-label="Open surfaces">
      <div class="topbar-tabs">
        <div
          class={`topbar-tab topbar-tab--home${isHomeActive() ? ' is-active' : ''}`}
          data-active={isHomeActive() ? 'true' : undefined}
          ref={(el) => tabElements.set('home', el)}
        >
          <button
            type="button"
            class="topbar-tab-main"
            aria-current={isHomeActive() ? 'page' : undefined}
            onClick={() => props.onSelectHome()}
            title="Home"
          >
            <House size={13} class="topbar-tab-home-icon" aria-hidden="true" />
            <span class="topbar-tab-label">Home</span>
          </button>
        </div>

        <For each={props.tabs} keyed={(tab) => tab.path}>
          {(session) => {
            const path = () => session().path
            const isActive = () =>
              props.activeSurface.type === 'session' && props.activeSurface.path === path()
            let tabEl: HTMLDivElement | undefined
            let tabKey = ''
            onCleanup(() => {
              if (tabEl && tabElements.get(tabKey) === tabEl) {
                tabElements.delete(tabKey)
              }
            })
            return (
              <div
                class={`topbar-tab${isActive() ? ' is-active' : ''}`}
                data-active={isActive() ? 'true' : undefined}
                ref={(el) => {
                  tabEl = el
                  tabKey = path()
                  tabElements.set(tabKey, el)
                }}
              >
                <Show
                  when={!(isActive() && props.editing)}
                  fallback={
                    <input
                      ref={props.onInputRef}
                      class="topbar-name-input"
                      aria-label="Rename session"
                      value={props.draft}
                      onInput={(e) => props.onDraftChange(e.currentTarget.value)}
                      onBlur={props.onCommitEdit}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') props.onCommitEdit()
                        if (e.key === 'Escape') props.onCancelEdit()
                      }}
                    />
                  }
                >
                  <button
                    type="button"
                    class="topbar-tab-main"
                    aria-current={isActive() ? 'page' : undefined}
                    onClick={() => props.onSelectSession(path())}
                    onDblClick={() => {
                      if (isActive()) props.onStartEdit()
                    }}
                    title={
                      isActive() ? `${session().title} — double-click to rename` : session().title
                    }
                  >
                    <SessionActivityDot
                      status={session().status}
                      worktreeBranch={session().worktreeBranch}
                    />
                    <span class="topbar-tab-label">{session().title}</span>
                    <SessionUnreadDot status={session().status} />
                  </button>
                  <button
                    type="button"
                    class="topbar-tab-close"
                    onClick={(event) => {
                      event.stopPropagation()
                      props.onCloseTab(path())
                    }}
                    title={`Close ${session().title}`}
                    aria-label={`Close ${session().title}`}
                  >
                    ×
                  </button>
                </Show>
              </div>
            )
          }}
        </For>
      </div>

      <button
        type="button"
        class="topbar-tab-add"
        onClick={() => props.onNewSession()}
        title={`New session (${formatKeyLabel(KEYBINDING_CONFIG.newSession.defaultKeys)})`}
        aria-label="New session"
      >
        <Plus size={14} aria-hidden="true" />
      </button>
    </nav>
  )
}
