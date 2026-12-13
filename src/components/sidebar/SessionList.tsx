/**
 * SessionList — the sidebar's session navigation: new-session actions, search,
 * Needs attention, Pinned and Recent sections, and arrow-key roving-tabindex
 * navigation.
 */
import { GitBranch, ListOrdered, Search } from '@/lib/icons'
import { createMemo, createSignal, createTrackedEffect, For, Show, untrack } from 'solid-js'
import type { ActivityEntry, ActivityStatus, SessionListItem, WorkspaceInfo } from '../../lib/ipc'
import type { GroupMode } from '../../types/session'
import { buildSidebarSections } from '../../lib/sidebarSections'
import { formatKeyLabel } from '../../lib/keybindings'
import { KEYBINDING_CONFIG } from '../../lib/keybindingConfig'
import { isMacPlatform } from '../../lib/shortcutFormat'
import { SessionRow } from './SessionRow'

export interface SessionListProps {
  sessions: SessionListItem[]
  activity: ActivityEntry[]
  workspaces: WorkspaceInfo[]
  activeSessionPath: string | null
  pinnedSessions: ReadonlySet<string>
  onSelectSession: (path: string) => void
  onNewSession: () => void
  onNewWorktreeSession?: () => void
  onPinSession: (path: string) => void
  onArchiveSession: (session: SessionListItem) => void
  onRenameSession: (path: string) => void
  onDeleteSession: (session: SessionListItem) => void
}

export function SessionList(props: SessionListProps) {
  const [query, setQuery] = createSignal('')
  const [groupBy, setGroupBy] = createSignal<GroupMode>('workspace')
  // Focus is tracked by session path so inserting a row (new session, pin)
  // can't slide the roving tab stop onto a different session.
  const [focusPath, setFocusPath] = createSignal<string | null>(null)
  // Refs are keyed by session path so re-created rows land under the same key.
  const rowRefs = new Map<string, HTMLButtonElement>()

  const sections = createMemo(() =>
    buildSidebarSections({
      sessions: props.sessions,
      activity: props.activity,
      workspaces: props.workspaces,
      pinned: props.pinnedSessions,
      query: query(),
      groupBy: groupBy(),
    })
  )
  const activityByPath = createMemo(() => {
    const map = new Map<string, ActivityStatus>()
    for (const entry of props.activity) {
      if (!map.has(entry.sessionPath)) map.set(entry.sessionPath, entry.status)
    }
    return map
  })
  // Rows absent from the workspace-scoped list are synthesized cross-workspace
  // attention rows — they carry the entry's derived workspace name as a hint.
  const listedPaths = createMemo(() => new Set(props.sessions.map((session) => session.path)))
  const workspaceHintFor = (session: SessionListItem) =>
    listedPaths().has(session.path) ? undefined : session.workspaceName || undefined

  // Flattened rows across every section/group — the unit arrow keys walk.
  const flatRows = createMemo(() =>
    sections().flatMap((section) => section.groups.flatMap((group) => group.sessions))
  )
  // Path → flat index, rebuilt whenever the visible rows change. No render-time
  // counters: a recreated row must resolve to the same index.
  const indexByPath = createMemo(() => {
    const map = new Map<string, number>()
    flatRows().forEach((session, index) => map.set(session.path, index))
    return map
  })

  // The focused index resolves through the path → index memo; an unknown or
  // unset path falls back to the first row.
  const focusedIndex = createMemo(() => indexByPath().get(focusPath() ?? '') ?? 0)

  // Drop a stale focus path across search/group re-renders. The read is
  // untracked — this effect tracks the row list only, not its own writes.
  createTrackedEffect(() => {
    const rows = flatRows()
    const focused = untrack(focusPath)
    if (rows.length > 0 && focused !== null && !indexByPath().has(focused)) {
      setFocusPath(null)
    }
  })

  const focusRow = (index: number) => {
    const rows = flatRows()
    if (rows.length === 0) return
    const next = Math.max(0, Math.min(rows.length - 1, index))
    const path = rows[next]?.path
    if (!path) return
    setFocusPath(path)
    rowRefs.get(path)?.focus()
  }

  const onListKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusRow(focusedIndex() + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusRow(focusedIndex() - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusRow(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusRow(flatRows().length - 1)
    } else if (event.key === 'Enter') {
      const target = flatRows()[focusedIndex()]
      if (target) {
        event.preventDefault()
        props.onSelectSession(target.path)
      }
    }
  }

  const toggleGroupBy = () => setGroupBy((m) => (m === 'workspace' ? 'time' : 'workspace'))

  return (
    <div class="sidebar-list">
      <div class="sidebar-actions">
        <button
          type="button"
          class="sidebar-new-session"
          onClick={props.onNewSession}
          title={`New session (${isMacPlatform() ? '⌘N' : 'Ctrl+N'})`}
        >
          New session
        </button>
        <Show when={props.onNewWorktreeSession}>
          {(onNewWorktree) => (
            <button
              type="button"
              class="sidebar-new-worktree"
              onClick={() => onNewWorktree()()}
              title={`New worktree session (${formatKeyLabel(KEYBINDING_CONFIG.newWorktreeSession.defaultKeys)})`}
              aria-label="New worktree session"
            >
              <GitBranch size={13} />
            </button>
          )}
        </Show>
      </div>

      <div class="sidebar-search">
        <Search size={13} class="sidebar-search-icon" />
        <input
          class="sidebar-search-input"
          placeholder="Search sessions"
          aria-label="Search sessions"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
      </div>

      <div class="sidebar-list-scroll">
        <Show
          when={flatRows().length > 0}
          fallback={
            <div class="sidebar-empty">
              {query().trim() ? `No sessions matching "${query()}"` : 'No sessions yet.'}
            </div>
          }
        >
          <For each={sections()} keyed={(section) => section.key}>
            {(section) => (
              <section class="sidebar-section" aria-label={section().label}>
                <div class="sidebar-section-heading">
                  <span>{section().label}</span>
                  <Show when={section().key === 'recent'}>
                    <button
                      type="button"
                      class="sidebar-group-toggle"
                      title={groupBy() === 'workspace' ? 'Group by time' : 'Group by workspace'}
                      aria-label="Toggle session grouping"
                      onClick={toggleGroupBy}
                    >
                      <ListOrdered size={12} />
                      {groupBy() === 'workspace' ? 'Workspace' : 'Time'}
                    </button>
                  </Show>
                </div>
                <For each={section().groups} keyed={(group) => group.key}>
                  {(group) => (
                    <div class="sidebar-group">
                      <Show when={section().groups.length > 1 || section().key === 'recent'}>
                        <Show when={section().key === 'recent'}>
                          <div class="sidebar-group-label">{group().label}</div>
                        </Show>
                      </Show>
                      <For each={group().sessions} keyed={(session) => session.path}>
                        {(session) => {
                          const path = () => session().path
                          const index = () => indexByPath().get(path()) ?? -1
                          return (
                            <SessionRow
                              ref={(el) => {
                                rowRefs.set(path(), el)
                              }}
                              session={session()}
                              active={path() === props.activeSessionPath}
                              pinned={props.pinnedSessions.has(path())}
                              activityStatus={activityByPath().get(path())}
                              workspaceHint={workspaceHintFor(session())}
                              focused={focusedIndex() === index()}
                              onFocus={() => setFocusPath(path())}
                              onKeyDown={onListKeyDown}
                              onSelect={() => props.onSelectSession(path())}
                              onPin={() => props.onPinSession(path())}
                              onArchive={() => props.onArchiveSession(session())}
                              onRename={() => props.onRenameSession(path())}
                              onDelete={() => props.onDeleteSession(session())}
                            />
                          )
                        }}
                      </For>
                    </div>
                  )}
                </For>
              </section>
            )}
          </For>
        </Show>
      </div>
    </div>
  )
}
