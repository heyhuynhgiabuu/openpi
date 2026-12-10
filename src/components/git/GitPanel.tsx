import { createSignal, createTrackedEffect, onSettled, Show } from 'solid-js'
import { useGitPanelActions } from '../../hooks/useGitPanelActions'
import { useGitPanelDerived } from '../../hooks/useGitPanelDerived'
import type { GitChangedFile, GitStatusResult, GitSyncAction } from '../../lib/ipc'
import type { DiffScope } from './DiffScopeSwitcher'
import { GitChangesTab } from './GitChangesTab'
import { GitConflictModal } from './GitConflictModal'
import { GitPanelHeader } from './GitPanelHeader'
import type { GitPanelProps, GitPanelTab } from './gitPanelTypes'

export function GitPanel(props: GitPanelProps) {
  const [status, setStatus] = createSignal<GitStatusResult | null>(null)
  const [statusLoaded, setStatusLoaded] = createSignal(false)
  const [commitMessage, setCommitMessage] = createSignal('')
  const [isCommitting, setIsCommitting] = createSignal(false)
  const [isGeneratingMsg, setIsGeneratingMsg] = createSignal(false)
  const [agentChangedFiles, setAgentChangedFiles] = createSignal<{
    count: number
    files: GitChangedFile[]
  } | null>(null)
  const [showingAgentChanges, setShowingAgentChanges] = createSignal(false)
  const [diffScope, setDiffScope] = createSignal<DiffScope>('branch')
  const [hasBaseBranch, setHasBaseBranch] = createSignal(false)
  const [commitOptionsOpen, setCommitOptionsOpen] = createSignal(false)
  const [commitAmend, setCommitAmend] = createSignal(false)
  const [commitSignoff, setCommitSignoff] = createSignal(false)
  const [syncingAction, setSyncingAction] = createSignal<GitSyncAction | null>(null)
  const [commitError, setCommitError] = createSignal<string | null>(null)
  const [syncMessage, setSyncMessage] = createSignal<string | null>(null)
  const [loadingDiff, setLoadingDiff] = createSignal<string | null>(null)
  const [localActiveTab, setLocalActiveTab] = createSignal<GitPanelTab>('changes')
  const [conflictPath, setConflictPath] = createSignal<string | null>(null)
  let mounted = true

  const derived = useGitPanelDerived({
    status,
    agentChangedFiles,
    showingAgentChanges,
    syncingAction,
  })

  const activeTab = () => props.activeTab ?? localActiveTab()
  const setActiveTab = (tab: GitPanelTab) => {
    props.onActiveTabChange?.(tab)
    setLocalActiveTab(tab)
  }

  onSettled(() => {
    window.openpi.notifyGitPanelMounted()
    const unsub = window.openpi.git.onAgentChangedFiles((payload) => {
      setAgentChangedFiles(payload)
      setShowingAgentChanges(false)
    })
    return unsub
  })

  createTrackedEffect(() => {
    const cwd = props.cwd
    let active = true
    setHasBaseBranch(false)
    void window.openpi.git
      .getGitBranchBase(cwd ?? undefined)
      .then((result) => {
        if (active && result?.base) setHasBaseBranch(true)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  })

  createTrackedEffect(() => {
    props.onBranchLabelChange?.(derived.branchLabel())
  })
  createTrackedEffect(() => {
    props.onSyncLabelChange?.(derived.syncLabel())
  })
  createTrackedEffect(() => {
    props.onSyncActionChange?.(syncingAction())
  })
  createTrackedEffect(() => {
    props.onSyncMessageChange?.(syncMessage())
  })

  createTrackedEffect(() => {
    const cwd = props.cwd
    mounted = true
    setStatus(null)
    setStatusLoaded(false)

    const unsub = window.openpi.git.onStatusChanged((nextStatus) => {
      if (!mounted) return
      setStatus(nextStatus)
      setStatusLoaded(true)
    })

    void window.openpi.git
      .getStatus(cwd ?? undefined)
      .then((nextStatus) => {
        if (!mounted) return
        setStatus(nextStatus)
        setStatusLoaded(true)
      })
      .catch(() => {
        if (!mounted) return
        setStatus(null)
        setStatusLoaded(true)
      })

    return () => {
      mounted = false
      unsub()
    }
  })

  const actions = useGitPanelActions({
    cwd: () => props.cwd,
    readOnly: () => Boolean(props.readOnly),
    hideHeader: () => Boolean(props.hideHeader),
    isMounted: () => mounted,
    status,
    setStatus,
    setStatusLoaded,
    diffScope,
    totalChanged: derived.totalChanged,
    commitMessage,
    setCommitMessage,
    commitAmend,
    setCommitAmend,
    commitSignoff,
    setCommitSignoff,
    setCommitOptionsOpen,
    setIsCommitting,
    setIsGeneratingMsg,
    setCommitError,
    syncingAction,
    setSyncingAction,
    setSyncMessage,
    setLoadingDiff,
    setConflictPath,
    onDiffOpen: (diff, files, index) => props.onDiffOpen(diff, files, index),
    onSelectChangeFile: props.onSelectChangeFile,
    onGitMutated: props.onGitMutated,
  })

  createTrackedEffect(() => {
    const version = props.syncVersion ?? 0
    if (version > 0) void actions.refreshStatus()
  })

  return (
    <aside class="git-panel" style={props.style} data-side={props.side ?? 'right'}>
      <Show when={!props.hideHeader}>
        <GitPanelHeader
          activeTab={activeTab()}
          totalChanged={derived.totalChanged()}
          status={status()}
          onActiveTabChange={setActiveTab}
          onDragHandleMouseDown={props.onDragHandleMouseDown}
          diffScope={diffScope()}
          onDiffScopeChange={setDiffScope}
          hasBaseBranch={hasBaseBranch()}
        />
      </Show>

      <Show when={activeTab() === 'changes'}>
        <GitChangesTab
          readOnly={props.readOnly}
          onRefresh={() => void actions.refreshStatus()}
          agentChangedFiles={agentChangedFiles()}
          showingAgentFiles={derived.showingAgentFiles()}
          statusLoaded={statusLoaded()}
          hasUpstream={Boolean(status()?.upstream)}
          totalChanged={derived.totalChanged()}
          stageableFiles={derived.stageableFiles()}
          pinnedAgentFiles={derived.pinnedAgentFiles()}
          conflictFiles={derived.conflictFiles()}
          stagedFiles={derived.stagedFiles()}
          unstagedFiles={derived.unstagedFiles()}
          untrackedFiles={derived.untrackedFiles()}
          loadingDiff={loadingDiff()}
          commitMessage={commitMessage()}
          isCommitting={isCommitting()}
          isGeneratingMessage={isGeneratingMsg()}
          commitOptionsOpen={commitOptionsOpen()}
          commitAmend={commitAmend()}
          commitSignoff={commitSignoff()}
          commitError={commitError()}
          syncingAction={syncingAction()}
          syncBlocked={derived.syncBlocked()}
          onReviewAgentChanges={() => setShowingAgentChanges((prev) => !prev)}
          onDismissAgentChanges={() => {
            setAgentChangedFiles(null)
            setShowingAgentChanges(false)
          }}
          onStageAll={() => void actions.handleStageAll()}
          onUnstageAll={() => void actions.handleUnstageAll()}
          onShowAllChanges={() => setShowingAgentChanges(false)}
          onFileClick={actions.handleFileClick}
          onStageToggle={actions.handleStageToggle}
          onCommitMessageChange={setCommitMessage}
          onGenerateCommitMessage={() => void actions.handleGenerateCommitMessage()}
          onCommit={(push) => void actions.handleCommit(push)}
          onCommitOptionsOpenChange={setCommitOptionsOpen}
          onCommitAmendChange={setCommitAmend}
          onCommitSignoffChange={setCommitSignoff}
          diffScope={diffScope()}
          onSync={(action) => void actions.handleSync(action)}
          onOpenHistory={props.onOpenHistory}
        />
      </Show>

      <Show when={!props.readOnly}>
        <GitConflictModal
          path={conflictPath()}
          cwd={props.cwd}
          onClose={() => setConflictPath(null)}
          onSaved={async () => {
            await actions.refreshStatus()
            props.onGitMutated?.()
          }}
        />
      </Show>
    </aside>
  )
}
