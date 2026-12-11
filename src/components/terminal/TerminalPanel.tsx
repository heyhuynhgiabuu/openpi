import {
  createMemo,
  createTrackedEffect,
  createSignal,
  For,
  onSettled,
  Show,
  untrack,
} from 'solid-js'
import { isMacPlatform } from '../../lib/shortcutFormat'
import { displayNameForWorkspaceLocation, isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { OutputPane } from './OutputPane'
import { terminalCwdLabel } from './shellIntegration'
import { TerminalPane } from './TerminalPane'

const DEFAULT_HEIGHT = 260
const MIN_HEIGHT = 120
const MAX_HEIGHT = 800
const PREF_KEY = 'terminalHeight'

interface TermTab {
  id: string
  label: string
  cwd: string
  isRemote?: boolean
  renamed?: boolean
  exited?: boolean
}

interface Props {
  cwd: string
  isOpen: boolean
  newTerminalRequest: number
  onClose: () => void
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

  const terminalLabel = (cwd: string, isRemote = isRemoteWorkspaceKey(cwd)) =>
    isRemote
      ? `ssh · ${isRemoteWorkspaceKey(cwd) ? displayNameForWorkspaceLocation(cwd) : terminalCwdLabel(cwd) || 'remote'}`
      : `shell · ${terminalCwdLabel(cwd) || 'terminal'}`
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
    setTermTabs((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t
        const nextLabel = terminalLabel(cwd, t.isRemote === true)
        if (t.cwd === cwd && (t.renamed || t.label === nextLabel)) return t
        return { ...t, cwd, label: t.renamed ? t.label : nextLabel }
      })
    )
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
    setTermTabs((prev) => prev.filter((t) => t.id !== id))
    if (activeTab() === id) setActiveTab('output')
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
                  style={{
                    display: activeTab() === id ? 'flex' : 'none',
                    flex: '1',
                    'min-height': '0',
                    overflow: 'hidden',
                  }}
                >
                  <TerminalPane
                    id={id}
                    cwd={tab()?.cwd ?? props.cwd}
                    isVisible={isVisible()}
                    onExit={onTerminalExit}
                    onCwdChange={onTerminalCwdChange}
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
