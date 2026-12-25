import {
  createMemo,
  createSignal,
  createTrackedEffect,
  For,
  onSettled,
  Show,
  untrack,
} from 'solid-js'
import { isMacPlatform } from '../../lib/shortcutFormat'
import { addTerminalSelection, clearActiveTerminalSelection } from '../../lib/terminalSelection'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { OutputPane } from './OutputPane'
import { TerminalPane } from './TerminalPane'
import { TerminalSelectionAction } from './TerminalSelectionAction'
import {
  applyTerminalCwdChange,
  applyTerminalTitleChange,
  clampTerminalHeight,
  createTerminalTab,
  DEFAULT_TERMINAL_HEIGHT,
  dropMismatchedWorkspaceTabs,
  restoreWorkspaceTerminals,
  setTerminalTabPtyId,
  TERMINAL_HEIGHT_PREF_KEY,
  type TermTab,
} from './terminalTabs'

interface Props {
  cwd: string
  isOpen: boolean
  newTerminalRequest: number
  onClose: () => void
  onFocusComposer?: () => void
}

export function TerminalPanel(props: Props) {
  const [activeTab, setActiveTab] = createSignal<'output' | string>('output')
  const [termTabs, setTermTabs] = createSignal<TermTab[]>([])
  const [height, setHeight] = createSignal(DEFAULT_TERMINAL_HEIGHT)
  const [renamingTabId, setRenamingTabId] = createSignal<string | null>(null)
  const [renameValue, setRenameValue] = createSignal('')
  let dragState: { startY: number; startHeight: number } | null = null
  let tabCount = 0
  let lastTerminalRequest = 0
  let restoreGen = 0
  let restoringCwd: string | null = null
  let disposed = false
  let renameInputRef: HTMLInputElement | undefined

  onSettled(() => {
    void window.openpi.getPref(TERMINAL_HEIGHT_PREF_KEY).then((v) => {
      const n = v ? Number.parseInt(v, 10) : Number.NaN
      if (!Number.isNaN(n)) setHeight(clampTerminalHeight(n))
    })
    const onMove = (e: MouseEvent) => {
      if (dragState)
        setHeight(clampTerminalHeight(dragState.startHeight + dragState.startY - e.clientY))
    }
    const onUp = (e: MouseEvent) => {
      if (!dragState) return
      const next = clampTerminalHeight(dragState.startHeight + dragState.startY - e.clientY)
      dragState = null
      void window.openpi.setPref(TERMINAL_HEIGHT_PREF_KEY, String(next))
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      disposed = true
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  })

  const onDragStart = (e: MouseEvent) => {
    e.preventDefault()
    dragState = { startY: e.clientY, startHeight: height() }
  }
  const terminalIds = () => termTabs().map((tab) => tab.id)
  const terminalById = (id: string) => termTabs().find((tab) => tab.id === id)
  const addTerminal = () => {
    const tab = createTerminalTab(props.cwd, () => `term-${++tabCount}`)
    setTermTabs((prev) => [...prev, tab])
    setActiveTab(tab.id)
  }
  createTrackedEffect(() => {
    const { kept, removedIds } = dropMismatchedWorkspaceTabs(untrack(termTabs), props.cwd)
    if (removedIds.size === 0) return
    setTermTabs(kept)
    if (removedIds.has(untrack(activeTab))) setActiveTab('output')
  })
  // Showing the panel restores surviving local shells once or starts one if none exist.
  createTrackedEffect(() => {
    if (props.newTerminalRequest > lastTerminalRequest) {
      lastTerminalRequest = props.newTerminalRequest
      return addTerminal()
    }
    if (!props.isOpen || untrack(termTabs).length > 0) return
    const listFn = window.openpi.pty.list
    if (isRemoteWorkspaceKey(props.cwd) || !listFn) return addTerminal()
    const cwd = props.cwd
    if (restoringCwd === cwd) return
    const gen = ++restoreGen
    restoringCwd = cwd
    void restoreWorkspaceTerminals(cwd, listFn, () => `term-${++tabCount}`)
      .then((tabs) => {
        if (gen !== restoreGen) return
        restoringCwd = null
        if (disposed || untrack(termTabs).length > 0 || props.cwd !== cwd) return
        if (tabs.length === 0) return addTerminal()
        setTermTabs(tabs)
        setActiveTab(tabs[0]?.id ?? 'output')
      })
      .catch(() => {
        if (gen === restoreGen) restoringCwd = null
      })
  })

  const onTerminalExit = (id: string) =>
    setTermTabs((prev) => prev.map((t) => (t.id === id ? { ...t, exited: true } : t)))
  const onTerminalCwdChange = (id: string, cwd: string) =>
    setTermTabs((prev) => applyTerminalCwdChange(prev, id, cwd))
  const onTerminalTitleChange = (id: string, title: string) =>
    setTermTabs((prev) => applyTerminalTitleChange(prev, id, title))
  const _startRename = (tab: TermTab) => {
    setRenamingTabId(tab.id)
    setRenameValue(tab.label)
    requestAnimationFrame(() => {
      renameInputRef?.focus()
      renameInputRef?.select()
    })
  }
  const _commitRename = () => {
    const id = renamingTabId()
    const label = renameValue().trim()
    if (id && label)
      setTermTabs((p) => p.map((t) => (t.id === id ? { ...t, label, renamed: true } : t)))
    setRenamingTabId(null)
    setRenameValue('')
  }
  const onPtyIdChange = (id: string, ptyId: string) =>
    setTermTabs((prev) => setTerminalTabPtyId(prev, id, ptyId))
  const closeTerminal = (id: string) => {
    const tab = terminalById(id)
    if (tab?.ptyId) void window.openpi.pty.close(tab.ptyId)
    clearActiveTerminalSelection(id)
    setTermTabs((prev) => prev.filter((t) => t.id !== id))
    if (activeTab() === id) setActiveTab('output')
  }

  const sendSelectionToChat = (id: string, text: string) => {
    const tab = terminalById(id)
    addTerminalSelection({ text, cwd: tab?.cwd ?? props.cwd, label: tab?.label })
    clearActiveTerminalSelection(id)
    props.onFocusComposer?.()
  }

  return (
    <Show when={props.isOpen}>
      <div class="terminal-panel" style={{ height: `${height()}px` }}>
        <button
          type="button"
          class="terminal-drag-handle"
          aria-label="Resize terminal panel"
          onMouseDown={onDragStart}
        />

        <div class="terminal-tabbar">
          <button
            type="button"
            class={`terminal-tab${activeTab() === 'output' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('output')}
          >
            Output
          </button>

          <For each={terminalIds()}>
            {(id) => {
              const tab = () => terminalById(id)
              return (
                <div
                  class={`terminal-tab terminal-tab-closable${activeTab() === id ? ' is-active' : ''}${tab()?.exited ? ' is-exited' : ''}`}
                >
                  <span
                    class={`terminal-tab-status ${tab()?.exited ? 'is-exited' : 'is-running'}`}
                    aria-hidden="true"
                  />
                  <Show
                    when={renamingTabId() === id}
                    fallback={
                      <button
                        type="button"
                        class="terminal-tab-label"
                        onClick={() => setActiveTab(id)}
                        onDblClick={() => {
                          const current = tab()
                          if (current) _startRename(current)
                        }}
                        title={`${tab()?.cwd ?? ''}${tab()?.exited ? ' — exited' : ''}`}
                      >
                        {tab()?.label ?? id}
                      </button>
                    }
                  >
                    <input
                      ref={(el) => (renameInputRef = el)}
                      class="terminal-tab-rename-input"
                      value={renameValue()}
                      onInput={(e) => setRenameValue(e.currentTarget.value)}
                      onBlur={_commitRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') _commitRename()
                        if (e.key === 'Escape') {
                          setRenamingTabId(null)
                          setRenameValue('')
                        }
                      }}
                    />
                  </Show>
                  <button
                    type="button"
                    class="terminal-tab-close"
                    onClick={(e) => {
                      e.stopPropagation()
                      closeTerminal(id)
                    }}
                  >
                    ×
                  </button>
                </div>
              )
            }}
          </For>

          <button
            type="button"
            class="terminal-tab-add"
            onClick={addTerminal}
            title={isRemoteWorkspaceKey(props.cwd) ? 'New SSH terminal' : 'New terminal'}
          >
            +
          </button>

          <div style={{ flex: '1' }} />

          <TerminalSelectionAction
            activeTabId={activeTab()}
            onAddSelection={(text) => sendSelectionToChat(activeTab(), text)}
          />

          <button
            type="button"
            class="terminal-panel-close"
            onClick={props.onClose}
            title={`Close panel (${isMacPlatform() ? '⌘J' : 'Ctrl+J'})`}
          >
            ×
          </button>
        </div>

        <div class="terminal-content">
          <Show when={activeTab() === 'output'}>
            <OutputPane />
          </Show>

          <For each={terminalIds()}>
            {(id) => {
              const tab = () => terminalById(id)
              const isVisible = createMemo(() => activeTab() === id && props.isOpen)
              return (
                <div
                  class="terminal-pane-slot"
                  style={{ display: activeTab() === id ? 'flex' : 'none' }}
                >
                  <Show when={isVisible() || !tab()?.ptyId || tab()?.exited}>
                    <TerminalPane
                      id={id}
                      ptyId={tab()?.ptyId}
                      exited={Boolean(tab()?.exited)}
                      cwd={tab()?.cwd ?? props.cwd}
                      label={tab()?.label}
                      isVisible={isVisible()}
                      onExit={onTerminalExit}
                      onPtyIdChange={onPtyIdChange}
                      onCwdChange={onTerminalCwdChange}
                      onTitleChange={onTerminalTitleChange}
                      onSendSelectionToChat={sendSelectionToChat}
                    />
                  </Show>
                </div>
              )
            }}
          </For>
        </div>
      </div>
    </Show>
  )
}
