/**
 * SessionList — the sidebar's session navigation: the on-demand search field,
 * collapsible Needs attention / Pinned / Recent sections, and arrow-key
 * roving-tabindex navigation.
 */
import { CheckCheck, Folder, Search, X } from '@/lib/icons'
import {
  createMemo,
  createSignal,
  createTrackedEffect,
  For,
  onCleanup,
  Show,
  untrack,
} from 'solid-js'
import type { ActivityEntry, ActivityStatus, SessionListItem, WorkspaceInfo } from '../../lib/ipc'
import type { GroupMode } from '../../types/session'
import { buildSidebarSections, type SidebarSortMode } from '../../lib/sidebarSections'
import { SessionRow } from './SessionRow'
import { SidebarSectionHeading } from './SidebarSectionHeading'

export interface SessionListProps {
  sessions: SessionListItem[]
  activity: ActivityEntry[]
  workspaces: WorkspaceInfo[]
  activeSessionPath: string | null
  pinnedSessions: ReadonlySet<string>
  /** Group/sort modes are owned by Sidebar (View menu). */
  groupBy: GroupMode
  sortBy: SidebarSortMode
  /** Settle all pending attention entries + mark inbox notifications read. */
  onMarkAllDone: () => void
  onSelectSession: (path: string) => void
  onPinSession: (path: string) => void
  onArchiveSession: (session: SessionListItem) => void
  onRenameSession: (path: string) => void
  onDeleteSession: (session: SessionListItem) => void
  /** The search field is on demand (header search button, /resume). */
  searchOpen?: boolean
  onCloseSearch?: () => void
}

export function SessionList(props: SessionListProps) {
  const [query, setQuery] = createSignal('')
  const [collapsedSections, setCollapsedSections] = createSignal<ReadonlySet<string>>(new Set())
  // A search shows every match: collapse is ignored while a query is active.
  // The filter only applies while the field is open — closing search from
  // the header must not leave the list silently filtered.
  const activeQuery = () => (props.searchOpen ? query() : '')
  const isCollapsed = (key: string) => !activeQuery().trim() && collapsedSections().has(key)
  const toggleSection = (key: string) =>
    setCollapsedSections((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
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
      query: activeQuery(),
      groupBy: props.groupBy,
      sortBy: props.sortBy,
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
    sections().flatMap((section) =>
      isCollapsed(section.key) ? [] : section.groups.flatMap((group) => group.sessions)
    )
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

  const closeSearch = () => {
    setQuery('')
    props.onCloseSearch?.()
  }
  // The list unmounts when the sidebar collapses and loses its query; close
  // search too so a later re-expand doesn't remount an empty field that
  // steals focus from the composer.
  // Deferred: Solid forbids reactive writes inside a disposal (owned scope).
  onCleanup(() => queueMicrotask(() => props.onCloseSearch?.()))

  return (
    <div class="sidebar-list">
      <Show when={props.searchOpen}>
        <div class="sidebar-search">
          <Search size={13} class="sidebar-search-icon" />
          <input
            ref={(el) => queueMicrotask(() => el.focus())}
            class="sidebar-search-input"
            placeholder="Search sessions"
            aria-label="Search sessions"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return
              e.preventDefault()
              closeSearch()
            }}
          />
          <button
            type="button"
            class="sidebar-search-close"
            title="Close search"
            aria-label="Close search"
            onClick={closeSearch}
          >
            <X size={12} />
          </button>
        </div>
      </Show>

      <div class="sidebar-list-scroll">
        <Show
          // Sections, not rows: collapsing every section must keep the headings.
          when={sections().length > 0}
          fallback={
            <div class="sidebar-empty">
              {activeQuery().trim()
                ? `No sessions matching "${activeQuery()}"`
                : 'No sessions yet.'}
            </div>
          }
        >
          <For each={sections()} keyed={(section) => section.key}>
            {(section) => (
              <section class="sidebar-section" aria-label={section().label}>
                <SidebarSectionHeading
                  section={section()}
                  collapsed={isCollapsed(section().key)}
                  onToggle={() => toggleSection(section().key)}
                >
                  <Show when={section().key === 'attention'}>
                    <button
                      type="button"
                      class="sidebar-group-toggle"
                      title="Mark all done"
                      aria-label="Mark all done"
                      onClick={props.onMarkAllDone}
                    >
                      <CheckCheck size={12} />
                    </button>
                  </Show>
                </SidebarSectionHeading>
                <Show when={!isCollapsed(section().key)}>
                  <For each={section().groups} keyed={(group) => group.key}>
                    {(group) => (
                      <div class="sidebar-group">
                        {/* A lone group's label repeats the only workspace/day — noise. */}
                        <Show when={section().key === 'recent' && section().groups.length > 1}>
                          <div class="sidebar-group-label">
                            <Show when={props.groupBy === 'workspace'}>
                              <Folder size={12} class="sidebar-group-icon" />
                            </Show>
                            <span class="sidebar-group-name">{group().label}</span>
                            <span class="sidebar-section-count">{group().sessions.length}</span>
                          </div>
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
                </Show>
              </section>
            )}
          </For>
        </Show>
      </div>
    </div>
  )
}
