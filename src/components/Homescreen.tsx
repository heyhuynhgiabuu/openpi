/**
 * Homescreen — OpenCode desktop v2 style: two-column layout.
 * Left: Projects (workspaces) + Settings/Help. Right: Search + Grouped sessions.
 */
import fuzzysort from 'fuzzysort'
import { FolderOpen, GitBranch, Globe, Search, Trash2 } from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import type { SessionListItem, WorkspaceInfo } from '../lib/ipc'
import { sanitizeSessionTitle } from '../lib/sessionTitle'
import { isRemoteWorkspaceKey } from '../lib/workspaceLocation'
import { formatRelativeTime, groupSessions } from '../lib/sessionView'
import { isMacPlatform } from '../lib/shortcutFormat'
import { formatKeyLabel } from '../lib/keybindings'
import { KEYBINDING_CONFIG } from '../lib/keybindingConfig'
import { useSessionActivity } from '../hooks/useSessionActivity'
import { InboxSection } from './sidebar/InboxSection'
import { UsageCard } from './usage/UsageCard'

interface Props {
  sessions: SessionListItem[]
  workspaces: WorkspaceInfo[]
  selectedWorkspacePath: string | null
  activeSessionPath: string | null
  onSelectSession: (path: string) => void
  onDeleteSession: (path: string) => void
  onNewSession: () => void
  onNewWorktreeSession?: () => void
  onOpenWorkspace: () => void
  onOpenSshWorkspace?: () => void
  onSelectWorkspace: (path: string) => void
  onClose: () => void
}

export function Homescreen(props: Props) {
  const [query, setQuery] = createSignal('')
  const activity = useSessionActivity()
  const activityByPath = createMemo(
    () => new Map(activity().map((entry) => [entry.sessionPath, entry.status]))
  )

  const filtered = createMemo(() => {
    const q = query().trim()
    if (!q) return props.sessions
    return fuzzysort
      .go(q, props.sessions, { keys: ['title', 'cwd'], threshold: -10000 })
      .map((r) => r.obj)
  })

  const grouped = createMemo(() => groupSessions(filtered(), 'time'))
  const usageWorkspaceLabel = createMemo(() => {
    const path = props.selectedWorkspacePath
    if (!path) return 'All projects'
    const name = props.workspaces.find((w) => w.path === path)?.displayName?.trim()
    if (name) return name
    const parts = path.replace(/\/$/, '').split('/')
    return parts[parts.length - 1] || path
  })

  const usageRefreshKey = createMemo(() => ({
    workspacePath: props.selectedWorkspacePath ?? undefined,
    revision: props.sessions
      .map(
        (session) =>
          `${session.path}:${session.updatedAt}:${session.inputTokens}:${session.outputTokens}:${session.cacheReadTokens}:${session.cacheWriteTokens}:${session.cost}`
      )
      .join('|'),
  }))

  return (
    <div class="homescreen">
      <div class="homescreen-shell">
        <UsageCard
          workspacePath={props.selectedWorkspacePath}
          workspaceLabel={usageWorkspaceLabel()}
          refreshRevision={usageRefreshKey().revision}
        />

        <div class="homescreen-main">
          {/* ── Left column: Projects ── */}
          <div class="homescreen-left">
            <div class="homescreen-left-header">
              <span class="homescreen-left-heading">Projects</span>
              <div class="flex items-center gap-1">
                <Show when={props.onOpenSshWorkspace}>
                  <button
                    type="button"
                    class="homescreen-left-add"
                    title="Connect SSH workspace"
                    onClick={props.onOpenSshWorkspace}
                  >
                    <Globe size={13} />
                  </button>
                </Show>
                <button
                  type="button"
                  class="homescreen-left-add"
                  title="Open workspace"
                  onClick={props.onOpenWorkspace}
                >
                  <FolderOpen size={14} />
                </button>
              </div>
            </div>

            <div class="homescreen-projects">
              <For
                each={props.workspaces}
                fallback={<div class="homescreen-empty-text">No projects</div>}
              >
                {(workspace) => {
                  const isSelected = workspace.path === props.selectedWorkspacePath
                  const isRemote = isRemoteWorkspaceKey(workspace.path)
                  return (
                    <button
                      type="button"
                      class={`homescreen-project${isSelected ? ' is-selected' : ''}`}
                      onClick={() => props.onSelectWorkspace(workspace.path)}
                      title={workspace.path}
                    >
                      <span class="homescreen-project-name">{workspace.displayName}</span>
                      <Show when={isRemote}>
                        <span class="ml-1.5 rounded bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[10px] opacity-75">
                          SSH
                        </span>
                      </Show>
                    </button>
                  )
                }}
              </For>
            </div>
          </div>

          {/* ── Right column: Recent sessions ── */}
          <div class="homescreen-right">
            <div class="homescreen-search">
              <Search size={15} class="homescreen-search-icon" />

              <input
                class="homescreen-search-input"
                placeholder="Search sessions"
                value={query()}
                onInput={(e) => setQuery(e.currentTarget.value)}
                autofocus
              />
            </div>

            <div class="homescreen-right-header">
              <span />
              <div class="homescreen-right-actions">
                <Show when={props.onNewWorktreeSession}>
                  {(onNewWorktree) => (
                    <button
                      type="button"
                      class="homescreen-new-worktree"
                      onClick={() => onNewWorktree()()}
                      title={`New worktree session (${formatKeyLabel(KEYBINDING_CONFIG.newWorktreeSession.defaultKeys)})`}
                      aria-label="New worktree session"
                    >
                      <GitBranch size={13} />
                      New worktree
                    </button>
                  )}
                </Show>
                <button
                  type="button"
                  class="homescreen-new-session"
                  onClick={props.onNewSession}
                  title={`New session (${isMacPlatform() ? '⌘N' : 'Ctrl+N'})`}
                >
                  <svg
                    aria-hidden="true"
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                  </svg>
                  New session
                </button>
              </div>
            </div>

            <InboxSection
              entries={activity()}
              onOpen={(path) => {
                props.onSelectSession(path)
                props.onClose()
              }}
            />
            <div class="homescreen-sessions">
              <Show
                when={filtered().length > 0}
                fallback={
                  <div class="homescreen-empty">
                    {query().trim()
                      ? `No sessions matching "${query()}"`
                      : 'No sessions yet. Start a prompt to create the first thread.'}
                  </div>
                }
              >
                <For each={grouped()}>
                  {(group) => (
                    <section class="homescreen-group">
                      <div class="homescreen-group-label">{group.label}</div>
                      <For each={group.sessions}>
                        {(session) => {
                          const isActive = session.path === props.activeSessionPath
                          const title = sanitizeSessionTitle(session.title) ?? 'Untitled session'
                          return (
                            <div class={`homescreen-session${isActive ? ' is-active' : ''}`}>
                              <button
                                type="button"
                                class="homescreen-session-open"
                                onClick={() => {
                                  if (!isActive) props.onSelectSession(session.path)
                                  props.onClose()
                                }}
                              >
                                <span class="homescreen-session-title">{title}</span>
                                <span class="homescreen-session-meta">
                                  <Show
                                    when={
                                      activityByPath().get(session.path) === 'running' ||
                                      activityByPath().get(session.path) === 'compacting'
                                    }
                                  >
                                    <span
                                      class="inbox-dot inbox-dot-running"
                                      title="Agent is running"
                                    />
                                  </Show>
                                  {formatRelativeTime(session.updatedAt)}
                                </span>
                              </button>
                              <button
                                type="button"
                                class="homescreen-session-delete"
                                aria-label={`Delete session ${title}`}
                                onClick={() => props.onDeleteSession(session.path)}
                              >
                                <Trash2 size={12} strokeWidth={1.5} aria-hidden="true" />
                              </button>
                            </div>
                          )
                        }}
                      </For>
                    </section>
                  )}
                </For>
              </Show>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
