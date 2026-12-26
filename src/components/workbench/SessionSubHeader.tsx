import { Check, CircleAlert, Copy, GitBranch, LayoutList, Loader2, PanelRight } from '@/lib/icons'
import { createMemo, Show } from 'solid-js'
import { useDiagnosticsReportCopy } from '../../hooks/useDiagnosticsReportCopy'
import { useToolbarFocus } from '../../hooks/useToolbarFocus'
import type { DiagnosticsBundle } from '../../lib/ipc'
import { KEYBINDING_CONFIG } from '../../lib/keybindingConfig'
import { formatKeyLabel } from '../../lib/keybindings'
import { formatWorkspaceTooltip, resolveSessionLocation } from '../../lib/sessionContext'
import { DevPreviewPopover } from '../DevPreviewPopover'
import { TopBarMoreMenu } from '../TopBarMoreMenu'

export interface SessionSubHeaderProps {
  workspaceName: string
  workspacePath: string
  worktreeBranch?: string | null
  gitBranch: string | null
  gitUpstream?: string | null
  onOpenWorkspace: () => void
  onBranchClick?: () => void
  sessionName: string
  activeSessionPath: string | null
  isPinnedSession?: boolean
  onRename: () => void
  onTogglePinSession?: () => void
  onArchiveSession?: () => void
  onForkSession?: () => void
  canFork?: boolean
  onNewSession: () => void
  onNewWorktreeSession?: () => void
  onNewGondolinSession?: () => void
  overviewOpen?: boolean
  onToggleOverview?: () => void
  rightPanelOpen?: boolean
  onToggleRightPanel?: () => void
  getDiagnosticsBundle?: () => Promise<DiagnosticsBundle>
  writeClipboard?: (text: string) => Promise<void>
}

export function SessionSubHeader(props: SessionSubHeaderProps) {
  const toolbarFocus = useToolbarFocus()
  const report = useDiagnosticsReportCopy({
    getBundle: () => props.getDiagnosticsBundle,
    writeClipboard: () => props.writeClipboard,
  })

  const location = createMemo(() =>
    resolveSessionLocation({
      workspacePath: props.workspacePath,
      worktreeBranch: props.worktreeBranch,
    })
  )

  const workspaceTooltip = createMemo(() =>
    formatWorkspaceTooltip(props.workspacePath, props.workspaceName)
  )

  const statusKind = () => {
    const current = report.state()
    if (current.type === 'copied' || current.type === 'failed') return current.type
    return 'idle'
  }

  const statusText = () => {
    const current = report.state()
    if (current.type === 'copied' || current.type === 'failed') return current.announcement
    return ''
  }

  const statusReason = () => {
    const current = report.state()
    return current.type === 'failed' ? current.reason : undefined
  }

  const reportTitle = () => {
    const current = report.state()
    switch (current.type) {
      case 'idle':
        return 'Copy redacted diagnostics report'
      case 'copying':
        return 'Copying redacted diagnostics report…'
      case 'copied':
        return 'Redacted diagnostics report copied to clipboard'
      case 'failed':
        return `Copy failed: ${current.reason}`
      default: {
        const exhaustive: never = current
        return exhaustive
      }
    }
  }

  const renderReportIcon = () => {
    const current = report.state()
    switch (current.type) {
      case 'idle':
        return <Copy size={13} aria-hidden="true" />
      case 'copying':
        return <Loader2 size={13} class="spin" aria-hidden="true" />
      case 'copied':
        return <Check size={13} aria-hidden="true" />
      case 'failed':
        return <CircleAlert size={13} aria-hidden="true" />
      default: {
        const exhaustive: never = current
        return exhaustive
      }
    }
  }

  return (
    <div class="session-subheader" aria-label="Session context">
      <div class="session-subheader-context">
        <Show when={location()}>
          {(getLoc) => (
            <span
              class="session-subheader-location-chip"
              data-location={getLoc().kind}
              title={getLoc().title}
            >
              {getLoc().label}
            </span>
          )}
        </Show>

        <Show when={props.workspaceName}>
          <button
            type="button"
            class="session-subheader-workspace"
            onClick={() => props.onOpenWorkspace()}
            title={workspaceTooltip()}
            aria-label={`Workspace ${props.workspaceName}, change workspace`}
          >
            <span class="session-subheader-workspace-name">{props.workspaceName}</span>
          </button>
        </Show>

        <Show when={props.gitBranch}>
          {(getBranch) => (
            <>
              <Show
                when={props.onBranchClick}
                fallback={
                  <span class="session-subheader-branch is-static" title={getBranch()}>
                    <GitBranch size={12} class="session-subheader-branch-icon" aria-hidden="true" />
                    <span class="session-subheader-branch-name">{getBranch()}</span>
                  </span>
                }
              >
                {(onClick) => (
                  <button
                    type="button"
                    class="session-subheader-branch"
                    onClick={() => onClick()()}
                    title={`Switch branch (${getBranch()})`}
                    aria-label={`Git branch ${getBranch()}, switch branch`}
                  >
                    <GitBranch size={12} class="session-subheader-branch-icon" aria-hidden="true" />
                    <span class="session-subheader-branch-name">{getBranch()}</span>
                  </button>
                )}
              </Show>
              <Show when={props.gitUpstream}>
                {(getUpstream) => (
                  <span class="session-subheader-upstream" title={getUpstream()}>
                    {getUpstream()}
                  </span>
                )}
              </Show>
            </>
          )}
        </Show>
      </div>

      <div class="session-subheader-right">
        <output class="session-subheader-status" data-state={statusKind()} title={statusReason()}>
          {statusText()}
        </output>

        <div
          class="session-subheader-actions"
          role="toolbar"
          aria-label="Session actions"
          ref={toolbarFocus.setToolbarRef}
        >
          <button
            type="button"
            class="session-subheader-report-btn"
            aria-disabled={report.state().type === 'copying' ? 'true' : undefined}
            data-copy-state={report.state().type}
            onClick={() => void report.copyReport()}
            title={reportTitle()}
          >
            {renderReportIcon()}
            <span>Copy report</span>
          </button>

          <DevPreviewPopover workspacePath={props.workspacePath} />

          <Show when={props.onToggleOverview}>
            {(onToggle) => (
              <button
                type="button"
                class="session-subheader-icon-btn"
                onClick={() => onToggle()()}
                title={`Toggle Overview Panel (${formatKeyLabel(KEYBINDING_CONFIG.toggleOverviewPanel.defaultKeys)})`}
                aria-label="Toggle Overview Panel"
                aria-pressed={props.overviewOpen ? 'true' : 'false'}
              >
                <LayoutList size={15} aria-hidden="true" />
              </button>
            )}
          </Show>

          <Show when={props.onToggleRightPanel}>
            {(onToggle) => (
              <button
                type="button"
                class="session-subheader-icon-btn"
                onClick={() => onToggle()()}
                title={`Toggle Side Panel (${formatKeyLabel(KEYBINDING_CONFIG.toggleFileTree.defaultKeys)})`}
                aria-label="Toggle Side Panel"
                aria-pressed={props.rightPanelOpen ? 'true' : 'false'}
              >
                <PanelRight size={15} aria-hidden="true" />
              </button>
            )}
          </Show>

          <TopBarMoreMenu
            sessionName={props.sessionName}
            sessionPath={props.activeSessionPath}
            workspacePath={props.workspacePath}
            isPinned={Boolean(props.isPinnedSession)}
            onRename={props.onRename}
            onTogglePin={props.onTogglePinSession}
            onArchive={props.onArchiveSession}
            onForkSession={props.onForkSession}
            canFork={props.canFork}
            onNewSession={props.onNewSession}
            onNewWorktreeSession={props.onNewWorktreeSession}
            onNewGondolinSession={props.onNewGondolinSession}
          />
        </div>
      </div>
    </div>
  )
}
