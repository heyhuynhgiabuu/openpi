// @vitest-environment jsdom
import { fireEvent, render } from '@solidjs/testing-library'
import { createRoot } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { createAppSessionMemos } from '../src/app/appSessionMemos'
import { TopBar } from '../src/components/TopBar'
import { createSessionNavigation } from '../src/hooks/sessionNavigation'
import { useAppKeybindings } from '../src/hooks/useAppKeybindings'
import type { SessionReady } from '../src/lib/ipc'

describe('Worktree UI wiring', () => {
  it('forwards worktree mode from both Command Palette and keyboard shortcut', async () => {
    const createNewSession = vi.fn(async () => undefined)
    let cleanup: (() => void) | undefined

    const dispose = createRoot((d) => {
      const kb = useAppKeybindings({
        customKeybindings: () => ({}),
        setCommandPaletteOpen: () => undefined,
        setTerminalOpen: () => undefined,
        setNewTerminalRequest: () => undefined,
        isSidePanelOpen: () => false,
        onToggleSidePanel: () => undefined,
        onToggleChangesPanel: () => undefined,
        toggleOverviewPanel: () => undefined,
        setFileSearchOpen: () => undefined,
        setFileFindOpen: () => undefined,
        setCustomizationsOpen: () => undefined,
        toggleSidebar: () => undefined,
        openFiles: () => [],
        activeFileIdx: () => 0,
        closeFile: () => undefined,
        triggerRename: undefined,
        isStreaming: () => false,
        createNewSession,
        openWorkspace: async () => undefined,
        openSshWorkspace: () => undefined,
      })

      const cmd = kb.paletteCommands().find((item) => item.id === 'newWorktreeSession')
      expect(cmd).toBeDefined()
      cmd?.run()
      expect(createNewSession).toHaveBeenCalledWith('worktree')

      createNewSession.mockClear()
      cleanup = kb.setupKeydownHandler()
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'n',
          code: 'KeyN',
          altKey: true,
          shiftKey: true,
          metaKey: true,
          bubbles: true,
        })
      )
      expect(createNewSession).toHaveBeenCalledWith('worktree')
      return d
    })

    cleanup?.()
    dispose()
  })

  it('uses ready.rootCwd instead of worktree cwd when starting another session from a worktree', async () => {
    const newSession = vi.fn(async () => undefined)
    const ready: SessionReady = {
      cwd: '/tmp/.openpi/worktrees/my-repo/wt-12345678',
      rootCwd: '/tmp/my-repo',
      worktreeBranch: 'openpi/12345678',
      sessionFile: 'durable://conv-1',
      sessionId: 'conv-1',
      sessionName: 'WT thread',
      model: null,
      thinkingLevel: null,
      runtime: 'durable',
    }
    const nav = createSessionNavigation({
      api: {
        pickWorkspace: async () => ({ cancelled: true }),
        openSession: async () => undefined,
        resolveSubSessionPath: async () => null,
        newSession,
      },
      getReady: () => ready,
      getParentStack: () => [],
      setParentStack: () => undefined,
      setError: () => undefined,
      sessionIndex: {
        loadSessionIndex: async () => undefined,
        selectedWorkspaceForQuery: () => null,
      },
    })

    await nav.createNewSession('worktree')
    expect(newSession).toHaveBeenCalledWith('/tmp/my-repo', 'worktree', undefined)

    await nav.createNewSession()
    expect(newSession).toHaveBeenLastCalledWith('/tmp/my-repo', undefined, undefined)
  })

  it('derives workspaceName from rootCwd and exposes worktreeBranch in appSessionMemos', () => {
    const ready: SessionReady = {
      cwd: '/Users/dev/.openpi/worktrees/openpi/wt-deadbeef',
      rootCwd: '/Users/dev/projects/openpi',
      worktreeBranch: 'openpi/deadbeef',
      sessionFile: 'durable://conv-wt',
      sessionId: 'conv-wt',
      sessionName: 'Feature worktree',
      model: null,
      thinkingLevel: null,
      runtime: 'durable',
    }
    const fakeSession = {
      sessionName: 'Feature worktree',
      messages: [],
      isStreaming: false,
      localActivityAt: 0,
      remoteSessionUpdatedAt: 0,
      remoteSessionStatus: null,
      remoteSessionMessages: [],
    }

    createRoot((dispose) => {
      const memos = createAppSessionMemos(fakeSession, () => ready)
      expect(memos.cwd()).toBe('/Users/dev/.openpi/worktrees/openpi/wt-deadbeef')
      expect(memos.workspaceName()).toBe('openpi')
      expect(memos.worktreeBranch()).toBe('openpi/deadbeef')
      dispose()
    })
  })

  it.each([
    ['ssh://prod-box/%2Fhome%2Fu%2Fproj', 'proj'],
    ['C:\\Users\\dev\\proj', 'proj'],
    ['/Users/dev/projects/openpi', 'openpi'],
    ['/Users/dev/foo\\bar', 'foo\\bar'],
    ['\\\\server\\share\\proj', 'proj'],
  ])('names the workspace %s as %s, never an encoded key or full path', (root, name) => {
    const ready: SessionReady = {
      cwd: root,
      sessionFile: 'durable://conv-ssh',
      sessionId: 'conv-ssh',
      sessionName: null,
      model: null,
      thinkingLevel: null,
      runtime: 'durable',
    }
    const fakeSession = {
      sessionName: null,
      messages: [],
      isStreaming: false,
      localActivityAt: 0,
      remoteSessionUpdatedAt: 0,
      remoteSessionStatus: null,
      remoteSessionMessages: [],
    }

    createRoot((dispose) => {
      expect(createAppSessionMemos(fakeSession, () => ready).workspaceName()).toBe(name)
      dispose()
    })
  })

  it('shows the Worktree badge in TopBar without duplicating sidebar session actions', () => {
    const { queryByLabelText, container, unmount } = render(() => (
      <TopBar
        workspaceName="openpi"
        worktreeBranch="openpi/a1b2c3d4"
        gitBranch="openpi/a1b2c3d4"
        sessionName="Worktree run"
        isStreaming={false}
        onRenameSession={() => undefined}
        onOpenWorkspace={() => undefined}
        onOpenSettings={() => undefined}
        sessions={[]}
        activeSessionPath="durable://conv-1"
        onSelectSession={() => undefined}
        onNewSession={() => undefined}
        onNewWorktreeSession={() => undefined}
        onToggleHomescreen={() => undefined}
      />
    ))

    // New session / worktree actions live in the sidebar (and the More menu);
    // the TopBar must not render a second copy.
    expect(queryByLabelText('New worktree thread')).toBeNull()
    expect(queryByLabelText('New thread')).toBeNull()

    const chip = container.querySelector('.topbar-worktree-chip')
    expect(chip?.textContent).toBe('Worktree')
    unmount()
  })

  it('orders the TopBar left zone: sidebar toggle, Home, command palette', () => {
    const onToggleSidebar = vi.fn()
    const onOpenCommandPalette = vi.fn()
    const { container, getByLabelText, unmount } = render(() => (
      <TopBar
        workspaceName="openpi"
        gitBranch="main"
        sessionName="s"
        isStreaming={false}
        onRenameSession={() => undefined}
        onOpenWorkspace={() => undefined}
        onOpenSettings={() => undefined}
        sessions={[]}
        activeSessionPath={null}
        onSelectSession={() => undefined}
        onNewSession={() => undefined}
        onToggleHomescreen={() => undefined}
        onToggleSidebar={onToggleSidebar}
        onOpenCommandPalette={onOpenCommandPalette}
      />
    ))
    const labels = [...container.querySelectorAll('.topbar-left-buttons > button')].map((b) =>
      b.getAttribute('aria-label')
    )
    expect(labels).toEqual(['Toggle sessions sidebar', 'Show homescreen', 'Open command palette'])
    fireEvent.click(getByLabelText('Toggle sessions sidebar'))
    fireEvent.click(getByLabelText('Open command palette'))
    expect(onToggleSidebar).toHaveBeenCalledTimes(1)
    expect(onOpenCommandPalette).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('shows the Needs attention count on the sidebar toggle only while collapsed', () => {
    const base = {
      workspaceName: 'openpi',
      gitBranch: 'main',
      sessionName: 's',
      isStreaming: false,
      onRenameSession: () => undefined,
      onOpenWorkspace: () => undefined,
      onOpenSettings: () => undefined,
      sessions: [],
      activeSessionPath: null,
      onSelectSession: () => undefined,
      onNewSession: () => undefined,
      onToggleHomescreen: () => undefined,
      onToggleSidebar: () => undefined,
    }
    const expanded = render(() => <TopBar {...base} attentionCount={3} sidebarCollapsed={false} />)
    expect(expanded.container.querySelector('.sidebar-rail-badge')).toBeNull()
    expanded.unmount()

    const collapsed = render(() => <TopBar {...base} attentionCount={3} sidebarCollapsed />)
    expect(collapsed.container.querySelector('.sidebar-rail-badge')?.textContent).toBe('3')
    expect(collapsed.getByLabelText('Toggle sessions sidebar, 3 need attention')).toBeTruthy()
    collapsed.unmount()

    const capped = render(() => <TopBar {...base} attentionCount={120} sidebarCollapsed />)
    expect(capped.container.querySelector('.sidebar-rail-badge')?.textContent).toBe('99+')
    capped.unmount()
  })
})
