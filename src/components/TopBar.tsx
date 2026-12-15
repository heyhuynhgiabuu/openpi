/**
 * TopBar — SolidJS version.
 * Header strip: macOS traffic-light spacer · session tabs + workspace/git · right-zone actions.
 */
import { GitBranch } from '@/lib/icons'
import { createSignal, createTrackedEffect, Show } from 'solid-js'
import type { ModelInfo } from '../lib/ipc'
import type { AwaitingPrompt } from '../hooks/useOpenPiSession'
import type { PrimarySessionTab, PrimarySurface } from '../hooks/usePrimaryTabs'
import { SessionProgressDot } from './conversation/SessionProgressDot'
import { TopBarRightZone } from './TopBarRightZone'
import { TopBarSessionTabs } from './TopBarSessionTabs'

interface Props {
  workspaceName: string
  worktreeBranch?: string | null
  gitBranch: string | null
  gitUpstream?: string | null
  onBranchClick?: () => void
  sessionName: string
  isStreaming: boolean
  /** Agent is blocked on a ctx.ui prompt (Pi 0.85 ui_prompt_start). */
  awaitingPrompt?: AwaitingPrompt | null
  onRenameSession: (name: string) => void
  onOpenWorkspace: () => void
  startRenameRef?: (fn: () => void) => void
  models?: ModelInfo[]
  currentModel?: ModelInfo | null
  onSelectModel?: (model: ModelInfo) => void
  // ── Primary surface tabs ─────────────────────────────────────────
  sessionTabs: PrimarySessionTab[]
  activeSurface: PrimarySurface
  activeSessionPath: string | null
  onSelectHome: () => void
  onSelectSession: (path: string) => void
  onCloseTab: (path: string) => void
  onNewSession: () => void
  onNewWorktreeSession?: () => void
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

  return (
    <header class="topbar drag">
      <div class="topbar-left-zone" aria-hidden="true" />

      {/* ── Center zone: primary surface tabs + workspace + git ── */}
      <div class="topbar-center no-drag">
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

        <Show when={props.sessionTabs.length > 0 || editing()}>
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
              </button>
              <Show when={props.gitUpstream}>
                <span class="topbar-upstream-chip">{props.gitUpstream}</span>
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
      />
    </header>
  )
}
