/**
 * TopBar — SolidJS version.
 * Header strip: macOS traffic-light spacer · primary surface tabs (+).
 */
import { createSignal, createTrackedEffect } from 'solid-js'
import type { PrimarySessionTab, PrimarySurface } from '../hooks/usePrimaryTabs'
import { runtimeCapabilities } from '../lib/daemon/runtimeCapabilities'
import { TopBarSessionTabs } from './TopBarSessionTabs'

interface Props {
  sessionName: string
  onRenameSession: (name: string) => void
  startRenameRef?: (fn: () => void) => void
  sessionTabs: PrimarySessionTab[]
  activeSurface: PrimarySurface
  onSelectHome: () => void
  onSelectSession: (path: string) => void
  onCloseTab: (path: string) => void
  onNewSession: () => void
}

export function TopBar(props: Props) {
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal('')
  let inputRef!: HTMLInputElement

  const startEdit = () => {
    if (props.activeSurface.type !== 'session') return
    setDraft(props.sessionName)
    setEditing(true)
    setTimeout(() => inputRef?.select(), 0)
  }

  createTrackedEffect(() => {
    const surface = props.activeSurface
    if (surface.type !== 'session') setEditing(false)
  })

  props.startRenameRef?.(startEdit)

  const commitEdit = () => {
    const trimmed = draft().trim()
    if (trimmed && trimmed !== props.sessionName) props.onRenameSession(trimmed)
    setEditing(false)
  }

  const isWebBrowser = () =>
    runtimeCapabilities().isWebMode && typeof window !== 'undefined' && !window.openpiAttach

  return (
    <header class="topbar drag" data-web-browser={isWebBrowser() ? 'true' : undefined}>
      <div class="topbar-left-zone" aria-hidden="true" />

      <div class="topbar-center">
        <TopBarSessionTabs
          tabs={props.sessionTabs}
          activeSurface={props.activeSurface}
          editing={editing()}
          draft={draft()}
          onInputRef={(el) => {
            inputRef = el
          }}
          onDraftChange={setDraft}
          onCommitEdit={commitEdit}
          onCancelEdit={() => setEditing(false)}
          onStartEdit={startEdit}
          onSelectHome={props.onSelectHome}
          onSelectSession={props.onSelectSession}
          onCloseTab={props.onCloseTab}
          onNewSession={props.onNewSession}
        />
      </div>
    </header>
  )
}
