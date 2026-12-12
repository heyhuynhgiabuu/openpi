/**
 * TopBar — SolidJS version.
 * Three-zone header: homescreen + new session · session tabs · workspace + git + settings.
 */
import { GitBranch, House, Plus } from '@/lib/icons'
import { createTrackedEffect, createMemo, createSignal, Show } from 'solid-js'
import type { ModelInfo, SessionListItem } from '../lib/ipc'
import type { AwaitingPrompt } from '../hooks/useOpenPiSession'
import { isMacPlatform } from '../lib/shortcutFormat'
import { formatKeyLabel } from '../lib/keybindings'
import { KEYBINDING_CONFIG } from '../lib/keybindingConfig'
import { formatSessionTabTitle } from '../lib/sessionTitle'
import { useSessionActivity } from '../hooks/useSessionActivity'
import { InboxBadgeButton } from './InboxBadgeButton'
import { NOTABLE_ACTIVITY_STATUSES } from '../lib/ipc'
import { SessionProgressDot } from './conversation/SessionProgressDot'
import { TopBarRightZone } from './TopBarRightZone'
import { TopBarSessionTabs } from './TopBarSessionTabs'

interface Props {
  workspaceName: string
  worktreeBranch?: string | null
  gitBranch: string | null
  gitStats?: { added: number; removed: number; untracked: number; changed?: number } | null
  gitUpstream?: string | null
  gitChangeCount?: number | null
  onBranchClick?: () => void
  sessionName: string
  isStreaming: boolean
  /** Agent is blocked on a ctx.ui prompt (Pi 0.85 ui_prompt_start). */
  awaitingPrompt?: AwaitingPrompt | null
  onRenameSession: (name: string) => void
  onOpenWorkspace: () => void
  onOpenSettings: () => void
  startRenameRef?: (fn: () => void) => void
  models?: ModelInfo[]
  currentModel?: ModelInfo | null
  onSelectModel?: (model: ModelInfo) => void
  // ── Session tabs ─────────────────────────────────────────────────
  sessions: SessionListItem[]
  activeSessionPath: string | null
  onSelectSession: (path: string) => void
  onNewSession: () => void
  onNewWorktreeSession?: () => void
  onToggleHomescreen: () => void
  workspacePath?: string
  isPinnedSession?: boolean
  onTogglePinSession?: () => void
  onArchiveSession?: () => void
  overviewOpen?: boolean
  onToggleOverview?: () => void
  rightPanelOpen?: boolean
  onToggleRightPanel?: () => void
}

export function TopBar(props: Props) {
  const activity = useSessionActivity()
  const inboxCount = createMemo(
    () => activity().filter((entry) => NOTABLE_ACTIVITY_STATUSES.has(entry.status)).length
  )
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal('')
  let inputRef!: HTMLInputElement

  const startEdit = () => {
    setDraft(props.sessionName)
    setEditing(true)
    setTimeout(() => inputRef?.select(), 0)
  }

  props.startRenameRef?.(startEdit)

  const commitEdit = () => {
    const trimmed = draft().trim()
    if (trimmed && trimmed !== props.sessionName) props.onRenameSession(trimmed)
    setEditing(false)
  }

  const [openSessionPaths, setOpenSessionPaths] = createSignal<string[]>([])

  createTrackedEffect(() => {
    const activePath = props.activeSessionPath
    if (!activePath) return
    setOpenSessionPaths((paths) => (paths.includes(activePath) ? paths : [...paths, activePath]))
  })

  const sessionTabs = createMemo(() => {
    const knownPaths = new Set(props.sessions.map((session) => session.path))
    const activePath = props.activeSessionPath
    const paths = openSessionPaths().filter((path) => path === activePath || knownPaths.has(path))

    if (activePath && !paths.includes(activePath)) paths.push(activePath)

    return paths.map((path) => {
      const session = props.sessions.find((item) => item.path === path)
      const rawTitle = session?.title || (path === activePath ? props.sessionName : '')
      return {
        path,
        title: formatSessionTabTitle(rawTitle),
      }
    })
  })

  const closeSessionTab = (path: string) => {
    const remainingPaths = sessionTabs()
      .map((session) => session.path)
      .filter((sessionPath) => sessionPath !== path)

    setOpenSessionPaths((paths) => paths.filter((sessionPath) => sessionPath !== path))

    if (path === props.activeSessionPath && remainingPaths.length > 0) {
      props.onSelectSession(remainingPaths[remainingPaths.length - 1])
    }
  }

  return (
    <header class="topbar drag">
      {/* ── Left zone: homescreen + new session ── */}
      <div class="topbar-left-zone">
        <div class="topbar-left-buttons">
          <button
            type="button"
            class="topbar-icon-btn no-drag"
            onClick={props.onToggleHomescreen}
            title="Show homescreen"
            aria-label="Show homescreen"
          >
            <House size={16} />
          </button>
          <InboxBadgeButton count={inboxCount()} onClick={props.onToggleHomescreen} />
          <button
            type="button"
            class="topbar-icon-btn no-drag"
            onClick={props.onNewSession}
            title={`New thread (${isMacPlatform() ? '⌘N' : 'Ctrl+N'})`}
            aria-label="New thread"
          >
            <Plus size={16} />
          </button>
          <Show when={props.onNewWorktreeSession}>
            {(onNewWorktree) => (
              <button
                type="button"
                class="topbar-icon-btn no-drag"
                onClick={() => onNewWorktree()()}
                title={`New worktree thread (${formatKeyLabel(KEYBINDING_CONFIG.newWorktreeSession.defaultKeys)})`}
                aria-label="New worktree thread"
              >
                <GitBranch size={15} />
              </button>
            )}
          </Show>
        </div>
      </div>

      {/* ── Center zone: session tabs + workspace + git ── */}
      <div class="topbar-center no-drag">
        <TopBarSessionTabs
          tabs={sessionTabs()}
          activeSessionPath={props.activeSessionPath}
          editing={editing()}
          draft={draft()}
          onInputRef={(el) => {
            inputRef = el
          }}
          onDraftChange={setDraft}
          onCommitEdit={commitEdit}
          onCancelEdit={() => setEditing(false)}
          onStartEdit={startEdit}
          onSelectSession={props.onSelectSession}
          onCloseTab={closeSessionTab}
        />

        <Show when={sessionTabs().length > 0 || editing()}>
          <span class="topbar-sep">in</span>
        </Show>

        <button
          type="button"
          class="topbar-workspace-btn no-drag"
          onClick={props.onOpenWorkspace}
          title="Change workspace"
        >
          {props.workspaceName}
        </button>

        <Show when={props.worktreeBranch}>
          {(getWorktreeBranch) => (
            <span
              class="topbar-worktree-chip"
              title={`Isolated Git worktree (${getWorktreeBranch()})`}
            >
              Worktree
            </span>
          )}
        </Show>

        <Show when={props.gitBranch}>
          {(getBranch) => (
            <>
              <button
                type="button"
                class="topbar-branch no-drag"
                onClick={props.onBranchClick}
                title={props.onBranchClick ? 'Switch branch' : undefined}
              >
                <GitBranch size={11} class="topbar-branch-icon" />
                {getBranch()}
                <Show
                  when={
                    props.gitStats &&
                    (props.gitStats.added > 0 ||
                      props.gitStats.removed > 0 ||
                      props.gitStats.untracked > 0)
                  }
                >
                  <span class="topbar-branch-stats">
                    <Show when={props.gitStats!.added > 0}>
                      <span class="topbar-stat-add">+{props.gitStats!.added}</span>
                    </Show>
                    <Show when={props.gitStats!.removed > 0}>
                      <span class="topbar-stat-rem">-{props.gitStats!.removed}</span>
                    </Show>
                    <Show when={props.gitStats!.untracked > 0}>
                      <span class="topbar-stat-unt">?{props.gitStats!.untracked}</span>
                    </Show>
                  </span>
                </Show>
              </button>
              <Show when={props.gitUpstream}>
                <span class="topbar-upstream-chip">{props.gitUpstream}</span>
              </Show>
              <Show when={props.gitChangeCount && props.gitChangeCount > 0}>
                <span class="topbar-change-count" title="Changed files">
                  {props.gitChangeCount}
                </span>
              </Show>
            </>
          )}
        </Show>

        <Show
          when={props.awaitingPrompt}
          fallback={
            <Show when={props.isStreaming}>
              <SessionProgressDot status="running" />
            </Show>
          }
        >
          <span
            class="topbar-awaiting"
            title={props.awaitingPrompt?.title ?? 'Waiting for your response'}
          >
            <SessionProgressDot status="background" />
          </span>
        </Show>
      </div>

      <TopBarRightZone
        sessionName={props.sessionName}
        activeSessionPath={props.activeSessionPath}
        workspacePath={props.workspacePath ?? ''}
        isPinnedSession={Boolean(props.isPinnedSession)}
        onRename={startEdit}
        onTogglePinSession={props.onTogglePinSession}
        onArchiveSession={props.onArchiveSession}
        onNewSession={props.onNewSession}
        onNewWorktreeSession={props.onNewWorktreeSession}
        overviewOpen={props.overviewOpen}
        onToggleOverview={props.onToggleOverview}
        rightPanelOpen={props.rightPanelOpen}
        onToggleRightPanel={props.onToggleRightPanel}
        onOpenSettings={props.onOpenSettings}
      />
    </header>
  )
}
