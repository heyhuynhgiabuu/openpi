/**
 * ArchivedList — the sidebar's archived-sessions view (entered from the View
 * menu). Render-only: rows come from useAppArchive, restore/delete reuse its
 * unarchive + delete-confirm paths, and the list refreshes through it.
 */
import { ArrowLeft, RotateCcw, Trash2 } from '@/lib/icons'
import { For, onSettled, Show } from 'solid-js'
import type { ArchivedSessionItem } from '../../lib/ipc'
import { formatRelativeTime } from '../../lib/sessionView'

export interface ArchivedListProps {
  items: ArchivedSessionItem[]
  onBack: () => void
  onRestore: (archivedPath: string) => void
  onDelete: (archivedPath: string) => void
}

export function ArchivedList(props: ArchivedListProps) {
  let backRef: HTMLButtonElement | undefined
  onSettled(() => backRef?.focus())
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- container-level Escape; row actions are real buttons
    <div
      class="sidebar-list sidebar-archived"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          props.onBack()
        }
      }}
    >
      <div class="sidebar-section-heading">
        <button
          ref={backRef}
          type="button"
          class="sidebar-section-toggle"
          aria-label="Back to sessions"
          onClick={props.onBack}
        >
          <ArrowLeft size={13} class="sidebar-section-icon" />
          <span class="sidebar-section-label">Archived</span>
        </button>
      </div>
      <div class="sidebar-list-scroll">
        <Show
          when={props.items.length > 0}
          fallback={<div class="sidebar-empty">No archived sessions</div>}
        >
          <For each={props.items} keyed={(item) => item.archivedPath}>
            {(item) => (
              <div class="sidebar-session sidebar-archived-row">
                <div class="sidebar-archived-main">
                  <span class="sidebar-session-title">{item().title || 'Untitled session'}</span>
                  <span class="sidebar-archived-meta">
                    <span class="sidebar-archived-workspace">{item().workspaceName}</span>
                    <time class="sidebar-session-time">
                      {formatRelativeTime(new Date(item().archivedAt).toISOString())}
                    </time>
                  </span>
                </div>
                <button
                  type="button"
                  class="sidebar-row-menu-trigger sidebar-archived-action"
                  title="Restore session"
                  aria-label="Restore session"
                  onClick={() => props.onRestore(item().archivedPath)}
                >
                  <RotateCcw size={13} />
                </button>
                <button
                  type="button"
                  class="sidebar-row-menu-trigger sidebar-archived-action is-danger"
                  title="Delete archived session"
                  aria-label="Delete archived session"
                  onClick={() => props.onDelete(item().archivedPath)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            )}
          </For>
        </Show>
      </div>
    </div>
  )
}
