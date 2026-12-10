import { fireEvent, render } from '@solidjs/testing-library'
import { describe, expect, it, vi } from 'vitest'
import { GitChangesTab } from '../src/components/git/GitChangesTab'
import type { GitChangedFile } from '../src/lib/ipc'

const sampleFile: GitChangedFile = {
  path: 'src/app.ts',
  status: 'M',
  staged: false,
  added: 3,
  removed: 1,
}

describe('GitChangesTab readOnly mode (Phase 9.3 SSH)', () => {
  it('shows SSH read-only header + Refresh, opens diff on click, and hides commit/stage controls', () => {
    const onFileClick = vi.fn()
    const onRefresh = vi.fn()

    const { getByText, queryByText, queryByLabelText } = render(() => (
      <GitChangesTab
        readOnly
        onRefresh={onRefresh}
        agentChangedFiles={null}
        showingAgentFiles={false}
        statusLoaded
        hasUpstream
        totalChanged={1}
        stageableFiles={[sampleFile]}
        pinnedAgentFiles={[]}
        conflictFiles={[]}
        stagedFiles={[]}
        unstagedFiles={[sampleFile]}
        untrackedFiles={[]}
        loadingDiff={null}
        commitMessage=""
        isCommitting={false}
        isGeneratingMessage={false}
        commitOptionsOpen={false}
        commitAmend={false}
        commitSignoff={false}
        commitError={null}
        syncingAction={null}
        syncBlocked={false}
        onReviewAgentChanges={vi.fn()}
        onDismissAgentChanges={vi.fn()}
        onStageAll={vi.fn()}
        onUnstageAll={vi.fn()}
        onShowAllChanges={vi.fn()}
        onFileClick={onFileClick}
        onStageToggle={vi.fn()}
        onCommitMessageChange={vi.fn()}
        onGenerateCommitMessage={vi.fn()}
        onCommit={vi.fn()}
        onCommitOptionsOpenChange={vi.fn()}
        onCommitAmendChange={vi.fn()}
        onCommitSignoffChange={vi.fn()}
        onSync={vi.fn()}
        diffScope="unstaged"
      />
    ))

    expect(getByText('SSH · Read-only Git')).toBeTruthy()
    expect(queryByText('Stage All')).toBeNull()
    expect(queryByLabelText('Stage src/app.ts')).toBeNull()
    expect(queryByText('Commit')).toBeNull()

    fireEvent.click(getByText('Refresh'))
    expect(onRefresh).toHaveBeenCalledTimes(1)

    fireEvent.click(getByText('app.ts'))
    expect(onFileClick).toHaveBeenCalledWith(sampleFile)
  })
})
