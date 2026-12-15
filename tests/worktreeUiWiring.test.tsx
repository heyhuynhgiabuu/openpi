// @vitest-environment jsdom
import { render } from '@solidjs/testing-library'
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
        sessionTabs={[
          {
            path: 'durable://conv-1',
            title: 'Worktree run',
            status: 'idle',
            worktreeBranch: 'openpi/a1b2c3d4',
          },
        ]}
        activeSurface={{ type: 'session', path: 'durable://conv-1' }}
        activeSessionPath="durable://conv-1"
        onSelectHome={() => undefined}
        onSelectSession={() => undefined}
        onCloseTab={() => undefined}
        onNewSession={() => undefined}
        onNewWorktreeSession={() => undefined}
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

  it('keeps the macOS left spacer in TopBar without duplicated rail controls', () => {
    const { container, queryByLabelText, unmount } = render(() => (
      <TopBar
        workspaceName="openpi"
        gitBranch="main"
        sessionName="s"
        isStreaming={false}
        onRenameSession={() => undefined}
        onOpenWorkspace={() => undefined}
        sessionTabs={[]}
        activeSurface={{ type: 'home' }}
        activeSessionPath={null}
        onSelectHome={() => undefined}
        onSelectSession={() => undefined}
        onCloseTab={() => undefined}
        onNewSession={() => undefined}
      />
    ))
    expect(container.querySelector('.topbar-left-zone')).toBeTruthy()
    expect(container.querySelectorAll('.topbar-left-zone button')).toHaveLength(0)
    expect(queryByLabelText('Toggle sessions sidebar')).toBeNull()
    expect(queryByLabelText('Show homescreen')).toBeNull()
    expect(queryByLabelText('Open command palette')).toBeNull()
    expect(queryByLabelText('Customize OpenPi')).toBeNull()
    unmount()
  })
})
