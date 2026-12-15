import { For, Show } from 'solid-js'

export interface TopBarSessionTab {
  path: string
  title: string
}

interface TopBarSessionTabsProps {
  tabs: TopBarSessionTab[]
  activeSessionPath: string | null
  editing: boolean
  draft: string
  onInputRef: (el: HTMLInputElement) => void
  onDraftChange: (value: string) => void
  onCommitEdit: () => void
  onCancelEdit: () => void
  onStartEdit: () => void
  onSelectSession: (path: string) => void
  onCloseTab: (path: string) => void
  homescreenOpen?: boolean
  onExitHomescreen?: () => void
}

export function TopBarSessionTabs(props: TopBarSessionTabsProps) {
  return (
    <div class="topbar-tabs">
      <Show
        when={!props.editing}
        fallback={
          <input
            ref={props.onInputRef}
            class="topbar-name-input"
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
        <For each={props.tabs}>
          {(session) => {
            const isActive = () => session.path === props.activeSessionPath
            return (
              <div class={`topbar-tab${isActive() ? ' is-active' : ''}`}>
                <button
                  type="button"
                  class="topbar-tab-main"
                  onClick={() => {
                    if (isActive()) {
                      if (props.homescreenOpen) props.onExitHomescreen?.()
                      return
                    }
                    props.onSelectSession(session.path)
                  }}
                  onDblClick={() => {
                    if (isActive() && !props.homescreenOpen) props.onStartEdit()
                  }}
                  title={
                    isActive()
                      ? props.homescreenOpen
                        ? 'Return to session'
                        : 'Double-click to rename session'
                      : 'Switch session'
                  }
                >
                  <span class="topbar-tab-label">{session.title}</span>
                </button>
                <button
                  type="button"
                  class="topbar-tab-close"
                  onClick={(event) => {
                    event.stopPropagation()
                    props.onCloseTab(session.path)
                  }}
                  title="Close session tab"
                  aria-label="Close session tab"
                >
                  ×
                </button>
              </div>
            )
          }}
        </For>
      </Show>
    </div>
  )
}
