import { FolderOpen, X } from '@/lib/icons'
import { createSignal, createTrackedEffect, For, Show } from 'solid-js'
import { z } from 'zod'
import type { DaemonClient } from '../../lib/daemon/daemonClient'
import { workspaceInfoSchema, type WorkspaceInfo } from '../../lib/ipc'

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export interface WebWorkspacePickerModalProps {
  readonly open: boolean
  readonly client: DaemonClient
  readonly onSelect: (workspacePath: string) => void
  readonly onClose: () => void
}

export function WebWorkspacePickerModal(props: WebWorkspacePickerModalProps) {
  const [workspaces, setWorkspaces] = createSignal<WorkspaceInfo[]>([])
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  let dialogEl: HTMLDivElement | undefined

  createTrackedEffect(() => {
    if (!props.open) return
    let active = true
    const prevFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    setLoading(true)
    setError(null)
    void props.client
      .rpc('workspaces.list', {}, z.array(workspaceInfoSchema))
      .then((list) => {
        if (active) setWorkspaces(list)
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load workspaces')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    queueMicrotask(() => {
      if (active) dialogEl?.focus()
    })

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        props.onClose()
        return
      }
      if (event.key === 'Tab' && dialogEl) {
        const focusables = [...dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)]
        if (focusables.length === 0) {
          event.preventDefault()
          dialogEl.focus()
          return
        }
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const current = document.activeElement
        if (event.shiftKey) {
          if (current === first || current === dialogEl || !dialogEl.contains(current)) {
            event.preventDefault()
            last.focus()
          }
        } else if (current === last || !dialogEl.contains(current)) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      active = false
      window.removeEventListener('keydown', onKeyDown)
      if (prevFocused?.isConnected) prevFocused.focus()
    }
  })

  return (
    <Show when={props.open}>
      <div
        class="web-ws-backdrop"
        role="presentation"
        onClick={(e) => {
          if (e.target === e.currentTarget) props.onClose()
        }}
      >
        <div
          ref={(el) => {
            dialogEl = el
          }}
          class="web-ws-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="web-ws-title"
          tabindex={-1}
        >
          <div class="web-ws-header">
            <h2 id="web-ws-title">Open registered workspace</h2>
            <button
              type="button"
              class="topbar-icon-btn"
              aria-label="Close workspace picker"
              onClick={props.onClose}
            >
              <X size={15} />
            </button>
          </div>

          <Show when={loading()}>
            <div class="web-ws-empty">Loading workspaces…</div>
          </Show>

          <Show when={!loading() && error()}>
            {(msg) => (
              <div class="web-pair-error" role="alert">
                {msg()}
              </div>
            )}
          </Show>

          <Show when={!loading() && !error() && workspaces().length === 0}>
            <div class="web-ws-empty">
              <p>No workspaces are registered on this daemon yet.</p>
              <code>node out/daemon/index.js workspace add /path/to/repo</code>
            </div>
          </Show>

          <Show when={!loading() && !error() && workspaces().length > 0}>
            <ul class="web-ws-list">
              <For each={workspaces()}>
                {(ws) => (
                  <li>
                    <button
                      type="button"
                      class="web-ws-item"
                      onClick={() => props.onSelect(ws.path)}
                    >
                      <FolderOpen size={15} />
                      <div class="web-ws-item-meta">
                        <span class="web-ws-item-name">{ws.displayName}</span>
                        <span class="web-ws-item-path">{ws.path}</span>
                      </div>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
      </div>
    </Show>
  )
}
