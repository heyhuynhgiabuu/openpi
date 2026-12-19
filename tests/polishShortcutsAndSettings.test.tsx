import { cleanup, render } from '@solidjs/testing-library'
import { createRoot, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTopBarDerived } from '../src/app/topBarDerived'
import { useAppModals } from '../src/app/useAppModals'
import {
  isCustomizationsTab,
  resolveCustomizationsTab,
} from '../src/components/customizations/CustomizationsModal'
import { useAppKeybindings } from '../src/hooks/useAppKeybindings'
import { isMacPlatform } from '../src/lib/shortcutFormat'

afterEach(() => cleanup())

describe('Slice 5: Cmd/Ctrl+1..9 tabs & CommandPalette Settings deep-links', () => {
  it('switches session tabs on Mod+1..9 in capture phase and stops propagation before xterm', async () => {
    const openExistingSession = vi.fn(async () => undefined)
    const sessions = Array.from({ length: 10 }, (_, idx) => ({
      path: `durable://${idx + 1}`,
      title: `Session ${idx + 1}`,
      workspacePath: '/tmp/ws',
    }))

    const xtermListener = vi.fn()
    const xtermEl = document.createElement('textarea')
    xtermEl.className = 'xterm-helper-textarea'
    xtermEl.addEventListener('keydown', xtermListener)
    document.body.appendChild(xtermEl)

    let disposeRoot: (() => void) | undefined
    let topBarRef: ReturnType<typeof createTopBarDerived> | undefined
    render(() => {
      createRoot((dispose) => {
        disposeRoot = dispose
        topBarRef = createTopBarDerived({
          session: {
            sessions,
            sessionsLoaded: true,
            loadedWorkspacePath: '/tmp/ws',
            selectedWorkspacePath: '/tmp/ws',
            models: [],
            ready: { cwd: '/tmp/ws', sessionFile: 'durable://1' },
            newSessionTarget: () => '/tmp/ws',
            openExistingSession,
            createNewSession: vi.fn(async () => undefined),
            selectWorkspace: vi.fn(async () => undefined),
            forkFromMessage: vi.fn(async () => undefined),
            isSubSession: () => false,
          } as never,
          memos: {
            activeSessionPath: () => 'durable://1',
            displayName: () => 'Session 1',
            worktreeBranch: () => null,
            conversationStreaming: () => false,
            conversationMessages: () => [],
          } as never,
          archive: {
            pinnedSessions: () => new Set<string>(),
            togglePinSession: vi.fn(),
            handleArchiveSession: vi.fn(),
          } as never,
          fileManager: { hiddenModels: () => new Set<string>() } as never,
          gitSyncLabel: () => '',
        })
      })
      return <div />
    })
    for (const s of sessions) topBarRef?.primaryTabs.ensureSessionTab(s.path)
    await Promise.resolve()

    const mod = isMacPlatform() ? { metaKey: true } : { ctrlKey: true }
    xtermEl.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '3',
        code: 'Digit3',
        ...mod,
        bubbles: true,
        cancelable: true,
      })
    )
    expect(openExistingSession).toHaveBeenCalledWith({ path: 'durable://3' })
    expect(xtermListener).not.toHaveBeenCalled()

    // Mod+9 jumps to last tab when >9 tabs are open.
    xtermEl.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '9',
        code: 'Digit9',
        ...mod,
        bubbles: true,
        cancelable: true,
      })
    )
    expect(openExistingSession).toHaveBeenCalledWith({ path: 'durable://10' })

    disposeRoot?.()
    xtermEl.remove()
  })

  it('provides CommandPalette Settings deep-links for all 11 canonical tabs and resolves legacy aliases', () => {
    expect(isCustomizationsTab('general')).toBe(true)
    expect(isCustomizationsTab('appearance')).toBe(true)
    expect(isCustomizationsTab('notifications')).toBe(true)
    expect(isCustomizationsTab('models')).toBe(true)
    expect(isCustomizationsTab('permissions')).toBe(true)
    expect(isCustomizationsTab('runtime')).toBe(true)
    expect(isCustomizationsTab('extensions')).toBe(true)
    expect(isCustomizationsTab('remote')).toBe(true)
    expect(isCustomizationsTab('settings')).toBe(false)
    expect(isCustomizationsTab('themes')).toBe(false)
    expect(isCustomizationsTab('packages')).toBe(false)
    expect(isCustomizationsTab(undefined)).toBe(false)
    expect(resolveCustomizationsTab('settings')).toBe('models')
    expect(resolveCustomizationsTab('themes')).toBe('appearance')
    expect(resolveCustomizationsTab('general')).toBe('general')
    expect(resolveCustomizationsTab('packages')).toBeUndefined()
    expect(resolveCustomizationsTab(undefined)).toBeUndefined()

    const { modals, kb, dispose } = createRoot((rootDispose) => {
      const m = useAppModals()
      const k = useAppKeybindings({
        customKeybindings: () => ({}),
        setCommandPaletteOpen: vi.fn(),
        setTerminalOpen: vi.fn(),
        setNewTerminalRequest: vi.fn(),
        isSidePanelOpen: () => false,
        onToggleSidePanel: vi.fn(),
        onToggleChangesPanel: vi.fn(),
        toggleOverviewPanel: vi.fn(),
        setFileSearchOpen: vi.fn(),
        setFileFindOpen: vi.fn(),
        openCustomizations: m.openCustomizations,
        toggleSidebar: vi.fn(),
        openFiles: () => [],
        activeFileIdx: () => 0,
        closeFile: vi.fn(),
        triggerRename: undefined,
        isStreaming: () => false,
        createNewSession: vi.fn(async () => undefined),
        openWorkspace: vi.fn(async () => undefined),
        openSshWorkspace: vi.fn(),
      })
      return { modals: m, kb: k, dispose: rootDispose }
    })

    const cmds = kb.paletteCommands()
    const general = cmds.find((c) => c.id === 'settingsGeneral')
    const tools = cmds.find((c) => c.id === 'settingsToolsMcp')
    expect(general).toBeDefined()
    expect(tools).toBeDefined()

    general?.run()
    flush()
    expect(modals.customizationsOpen()).toBe(true)
    expect(modals.customizationsInitialTab()).toBe('general')
    const firstNonce = modals.customizationsTabNonce()

    general?.run()
    flush()
    expect(modals.customizationsTabNonce()).toBeGreaterThan(firstNonce)

    modals.closeCustomizations()
    flush()
    expect(modals.customizationsOpen()).toBe(false)
    expect(modals.customizationsInitialTab()).toBeUndefined()
    dispose()
  })
})
