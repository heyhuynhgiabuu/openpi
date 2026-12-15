import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TopBar } from '../src/components/TopBar'
import {
  SessionSubHeader,
  type SessionSubHeaderProps,
} from '../src/components/workbench/SessionSubHeader'
import { WorkbenchLayout } from '../src/components/workbench/WorkbenchLayout'
import { resetDiagnosticsAnnouncementForTests } from '../src/hooks/useDiagnosticsReportCopy'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { DiagnosticsBundle } from '../src/lib/ipc'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

vi.mock('../src/components/sidebar/Sidebar', () => ({ Sidebar: () => <div /> }))
vi.mock('../src/components/workbench/AppRail', () => ({ AppRail: () => <div /> }))
vi.mock('../src/components/Homescreen', () => ({ Homescreen: () => <div>Homescreen</div> }))
vi.mock('../src/components/workbench/ConversationWorkspace', () => ({
  ConversationWorkspace: () => <div>Workspace</div>,
}))
vi.mock('../src/components/terminal/TerminalPanel', () => ({ TerminalPanel: () => <div /> }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  resetDiagnosticsAnnouncementForTests()
})

function makeBundle(): DiagnosticsBundle {
  return {
    generatedAt: '2026-12-15T00:00:00.000Z',
    app: { name: 'OpenPi', version: '0.9.0' },
    runtime: { electron: '35.0.0', node: '22.0.0', platform: 'darwin' },
    workspace: { cwd: '$WORKSPACE', trusted: true },
    sidecar: { hostCreated: false, activeSession: true },
    resources: null,
    git: { branch: 'main' },
    database: { main: { exists: true, bytes: 1024 } },
    notes: ['Secrets and sensitive paths are redacted in Electron main.'],
  }
}

function makeProps(overrides: Partial<SessionSubHeaderProps> = {}): SessionSubHeaderProps {
  return {
    workspaceName: 'openpi',
    workspacePath: '/Users/dev/openpi',
    worktreeBranch: null,
    gitBranch: 'main',
    gitUpstream: 'origin/main',
    onOpenWorkspace: vi.fn(),
    onBranchClick: vi.fn(),
    sessionName: 'Alpha session',
    activeSessionPath: 'durable://1',
    isPinnedSession: false,
    onRename: vi.fn(),
    onTogglePinSession: vi.fn(),
    onArchiveSession: vi.fn(),
    onNewSession: vi.fn(),
    onNewWorktreeSession: vi.fn(),
    overviewOpen: false,
    onToggleOverview: vi.fn(),
    rightPanelOpen: true,
    onToggleRightPanel: vi.fn(),
    getDiagnosticsBundle: vi.fn(async () => makeBundle()),
    writeClipboard: vi.fn(async () => undefined),
    ...overrides,
  }
}

describe('SessionSubHeader (#348)', () => {
  it('distinguishes local, SSH, and worktree location chips and hides empty context', () => {
    const localView = render(() => <SessionSubHeader {...makeProps()} />)
    expect(localView.container.querySelector('[data-location="local"]')?.textContent).toBe('Local')
    localView.unmount()

    const sshKey = formatRemoteWorkspaceKey('devbox', '/srv/app')
    const sshView = render(() => (
      <SessionSubHeader {...makeProps({ workspaceName: 'devbox:app', workspacePath: sshKey })} />
    ))
    const sshChip = sshView.container.querySelector('[data-location="ssh"]')
    expect(sshChip?.textContent).toBe('SSH')
    expect(sshChip?.getAttribute('title')).toContain('devbox: /srv/app')
    sshView.unmount()

    const wtView = render(() => (
      <SessionSubHeader {...makeProps({ worktreeBranch: 'openpi/wt-1' })} />
    ))
    expect(wtView.container.querySelector('[data-location="worktree"]')?.textContent).toBe(
      'Worktree'
    )
    wtView.unmount()

    const emptyView = render(() => (
      <SessionSubHeader
        {...makeProps({
          workspaceName: '',
          workspacePath: '',
          gitBranch: null,
          gitUpstream: 'origin/main',
        })}
      />
    ))
    expect(emptyView.container.querySelector('.session-subheader-location-chip')).toBeNull()
    expect(emptyView.container.querySelector('.session-subheader-workspace')).toBeNull()
    expect(emptyView.container.querySelector('.session-subheader-branch')).toBeNull()
    expect(emptyView.container.querySelector('.session-subheader-upstream')).toBeNull()
  })

  it('wires workspace/branch controls, preserves truncation-safe structure, and omits Settings', () => {
    const longWorkspace = 'super-long-monorepo-workspace-name-for-truncation-verification'
    const props = makeProps({
      workspaceName: longWorkspace,
      gitBranch: 'feat/348-session-subheader-report',
      gitUpstream: 'origin/feat/348-session-subheader-report',
    })
    const { container } = render(() => <SessionSubHeader {...props} />)

    const context = container.querySelector('.session-subheader-context')
    const right = container.querySelector('.session-subheader-right')
    expect(context).toBeTruthy()
    expect(right).toBeTruthy()
    expect(context?.contains(right ?? null)).toBe(false)

    const wsBtn = container.querySelector<HTMLButtonElement>('.session-subheader-workspace')
    const branchBtn = container.querySelector<HTMLButtonElement>('.session-subheader-branch')
    expect(wsBtn?.textContent).toBe(longWorkspace)
    expect(wsBtn?.getAttribute('title')).toContain('/Users/dev/openpi')
    expect(branchBtn?.textContent).toContain('feat/348-session-subheader-report')
    expect(container.querySelector('.session-subheader-upstream')?.textContent).toBe(
      'origin/feat/348-session-subheader-report'
    )

    if (!wsBtn || !branchBtn) throw new Error('expected workspace and branch buttons')
    fireEvent.click(wsBtn)
    fireEvent.click(branchBtn)
    expect(props.onOpenWorkspace).toHaveBeenCalledTimes(1)
    expect(props.onBranchClick).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /Settings|Customize OpenPi/i })).toBeNull()
  })

  it('copies redacted diagnostics JSON, announces outside toolbar, and handles failures + retries', async () => {
    vi.useFakeTimers()
    const bundle = makeBundle()
    const getDiagnosticsBundle = vi.fn(async () => bundle)
    const writeClipboard = vi.fn(async () => undefined)

    render(() => <SessionSubHeader {...makeProps({ getDiagnosticsBundle, writeClipboard })} />)

    const toolbar = screen.getByRole('toolbar', { name: 'Session actions' })
    const status = screen.getByRole('status')
    const copyBtn = screen.getByRole('button', { name: /Copy report/i })
    expect(toolbar.contains(status)).toBe(false)
    expect(copyBtn.contains(status)).toBe(false)
    expect(copyBtn.getAttribute('aria-pressed')).toBeNull()

    fireEvent.click(copyBtn)
    await vi.waitFor(() => expect(status.getAttribute('data-state')).toBe('copied'))
    expect(getDiagnosticsBundle).toHaveBeenCalledTimes(1)
    expect(writeClipboard).toHaveBeenCalledWith(JSON.stringify(bundle, null, 2))
    expect(status.textContent).toBe('Copied')

    fireEvent.click(copyBtn)
    await vi.waitFor(() => expect(writeClipboard).toHaveBeenCalledTimes(2))
    expect(status.textContent).toBe('Copied\u00A0')

    vi.advanceTimersByTime(2500)
    flush()
    expect(status.getAttribute('data-state')).toBe('idle')
    expect(status.textContent).toBe('')

    writeClipboard.mockRejectedValueOnce(new Error('Clipboard denied'))
    fireEvent.click(copyBtn)
    await vi.waitFor(() => expect(status.getAttribute('data-state')).toBe('failed'))
    expect(status.textContent).toBe('Copy failed')
    expect(status.getAttribute('title')).toBe('Clipboard denied')
    expect(copyBtn.hasAttribute('disabled')).toBe(false)

    fireEvent.click(copyBtn)
    await vi.waitFor(() => expect(status.getAttribute('data-state')).toBe('copied'))
  })

  it('guards concurrent copies with aria-disabled and wires toolbar actions + roving focus', async () => {
    let resolveBundle: ((value: DiagnosticsBundle) => void) | undefined
    const getDiagnosticsBundle = vi.fn(
      () => new Promise<DiagnosticsBundle>((resolve) => void (resolveBundle = resolve))
    )
    const props = makeProps({ getDiagnosticsBundle })
    render(() => <SessionSubHeader {...props} />)

    const copyBtn = screen.getByRole('button', { name: /Copy report/i })
    const overviewBtn = screen.getByRole('button', { name: 'Toggle Overview Panel' })
    const sideBtn = screen.getByRole('button', { name: 'Toggle Side Panel' })
    const moreBtn = screen.getByRole('button', { name: 'More session actions' })

    expect(overviewBtn.getAttribute('aria-pressed')).toBe('false')
    expect(sideBtn.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(copyBtn)
    flush()
    expect(copyBtn.getAttribute('aria-disabled')).toBe('true')
    expect(copyBtn.hasAttribute('disabled')).toBe(false)
    fireEvent.click(copyBtn)
    expect(getDiagnosticsBundle).toHaveBeenCalledTimes(1)
    resolveBundle?.(makeBundle())
    await vi.waitFor(() => expect(copyBtn.getAttribute('aria-disabled')).toBeNull())

    fireEvent.click(overviewBtn)
    fireEvent.click(sideBtn)
    expect(props.onToggleOverview).toHaveBeenCalledTimes(1)
    expect(props.onToggleRightPanel).toHaveBeenCalledTimes(1)

    copyBtn.focus()
    fireEvent.keyDown(copyBtn, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(overviewBtn)
    fireEvent.keyDown(overviewBtn, { key: 'End' })
    expect(document.activeElement).toBe(moreBtn)
    fireEvent.keyDown(moreBtn, { key: 'Home' })
    expect(document.activeElement).toBe(copyBtn)

    fireEvent.click(moreBtn)
    flush()
    fireEvent.click(screen.getByRole('menuitem', { name: /^Rename$/i }))
    expect(props.onRename).toHaveBeenCalledTimes(1)
  })

  it('hides SessionSubHeader when Home is active and keeps TopBar to primary tabs + only', () => {
    const [homescreenOpen, setHomescreenOpen] = createSignal(false)
    const noop = vi.fn()
    // SAFETY: AppRail, Sidebar, Homescreen, ConversationWorkspace, and TerminalPanel are mocked above.
    const layoutProps = {
      session: { gitStats: null, branchLeafId: () => null, treeVersion: () => 0 },
      fm: {},
      agentReview: { changes: [] },
      layout: { setWorkbenchRef: noop, previewWidth: () => 400, resizePreview: noop },
      memos: {
        activeSessionPath: () => 'durable://1',
        cwd: () => '/ws/openpi',
        workspaceName: () => 'openpi',
        conversationMessages: () => [],
        conversationStreaming: () => false,
        showRemoteSessionBar: () => false,
        promptHistory: () => [],
      },
      sidebar: {
        width: () => 240,
        collapsed: () => true,
        toggleCollapsed: noop,
        resize: noop,
        persistWidth: noop,
      },
      archive: {
        pinnedSessions: () => new Set<string>(),
        togglePinSession: noop,
        handleArchiveGroup: noop,
      },
      displayPreferences: DEFAULT_DISPLAY_PREFERENCES,
      visibleModels: () => [],
      attentionCount: 0,
      get homescreenOpen() {
        return homescreenOpen()
      },
      terminalOpen: false,
      newTerminalRequest: 0,
    } as unknown as Parameters<typeof WorkbenchLayout>[0]

    const { container } = render(() => (
      <div>
        <TopBar
          sessionName="Alpha"
          onRenameSession={noop}
          sessionTabs={[
            { path: 'durable://1', title: 'Alpha', status: 'idle', worktreeBranch: null },
          ]}
          activeSurface={{ type: 'session', path: 'durable://1' }}
          onSelectHome={noop}
          onSelectSession={noop}
          onCloseTab={noop}
          onNewSession={noop}
        />
        <WorkbenchLayout {...layoutProps} sessionHeader={<SessionSubHeader {...makeProps()} />} />
      </div>
    ))

    const topbar = container.querySelector('header.topbar')
    expect(topbar?.querySelector('.topbar-tabs-nav')).toBeTruthy()
    expect(topbar?.querySelector('.topbar-tab-add')).toBeTruthy()
    expect(topbar?.querySelectorAll('button')).toHaveLength(4)

    expect(container.querySelector('.session-subheader')).toBeTruthy()
    setHomescreenOpen(true)
    flush()
    expect(container.querySelector('.session-subheader')).toBeNull()
    setHomescreenOpen(false)
    flush()
    expect(container.querySelector('.session-subheader')).toBeTruthy()
  })
})
