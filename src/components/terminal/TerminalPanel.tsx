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
  terminalLabel,
  type TermTab,
} from './terminalTabs'

const DEFAULT_HEIGHT = 260
const MIN_HEIGHT = 120
const MAX_HEIGHT = 800
const PREF_KEY = 'terminalHeight'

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
  const [height, setHeight] = createSignal(DEFAULT_HEIGHT)
  const [renamingTabId, setRenamingTabId] = createSignal<string | null>(null)
  const [renameValue, setRenameValue] = createSignal('')
  let dragState: { startY: number; startHeight: number } | null = null
  let tabCount = 0
  let lastTerminalRequest = 0
  let renameInputRef: HTMLInputElement | undefined

  onSettled(() => {
    void window.openpi.getPref(PREF_KEY).then((v) => {
      if (v) {
        const n = Number.parseInt(v, 10)
        if (!Number.isNaN(n)) setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, n)))
      }
    })

    const onMove = (e: MouseEvent) => {
      if (!dragState) return
      const dy = dragState.startY - e.clientY
      setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, dragState.startHeight + dy)))
    }

    const onUp = (e: MouseEvent) => {
      if (!dragState) return
      const dy = dragState.startY - e.clientY
      const newH = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, dragState.startHeight + dy))
      dragState = null
      void window.openpi.setPref(PREF_KEY, String(newH))
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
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
    tabCount += 1
    const id = `term-${tabCount}`
    const cwd = props.cwd
    const isRemote = isRemoteWorkspaceKey(cwd)
    setTermTabs((prev) => [...prev, { id, cwd, isRemote, label: terminalLabel(cwd, isRemote) }])
    setActiveTab(id)
  }

  createTrackedEffect(() => {
    const isRemote = isRemoteWorkspaceKey(props.cwd)
    const removed = untrack(termTabs).filter((t) => Boolean(t.isRemote) !== isRemote)
    if (removed.length === 0) return
    const removedIds = new Set(removed.map((t) => t.id))
    setTermTabs((prev) => prev.filter((t) => !removedIds.has(t.id)))
    if (removedIds.has(untrack(activeTab))) setActiveTab('output')
  })

  // Showing the panel never stacks shells: it starts one only when there is none,
  // and only an explicit New Terminal request adds another.
  createTrackedEffect(() => {
    const req = props.newTerminalRequest
    const isOpen = props.isOpen
    if (req > lastTerminalRequest) {
      lastTerminalRequest = req
      addTerminal()
      return
    }
    if (isOpen && untrack(termTabs).length === 0) addTerminal()
  })

  const onTerminalExit = (id: string) => {
    setTermTabs((prev) => prev.map((t) => (t.id === id ? { ...t, exited: true } : t)))
  }

  const onTerminalCwdChange = (id: string, cwd: string) => {
    setTermTabs((prev) => applyTerminalCwdChange(prev, id, cwd))
  }

  const onTerminalTitleChange = (id: string, title: string) => {
    setTermTabs((prev) => applyTerminalTitleChange(prev, id, title))
  }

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
    if (id && label) {
      setTermTabs((prev) => prev.map((t) => (t.id === id ? { ...t, label, renamed: true } : t)))
    }
    setRenamingTabId(null)
    setRenameValue('')
  }

  const closeTerminal = (id: string) => {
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
                      ref={(el) => {
                        renameInputRef = el
                      }}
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
                  <TerminalPane
                    id={id}
                    cwd={tab()?.cwd ?? props.cwd}
                    label={tab()?.label}
                    isVisible={isVisible()}
                    onExit={onTerminalExit}
                    onCwdChange={onTerminalCwdChange}
                    onTitleChange={onTerminalTitleChange}
                    onSendSelectionToChat={sendSelectionToChat}
                  />
                </div>
              )
            }}
          </For>
        </div>
      </div>
    </Show>
  )
}
