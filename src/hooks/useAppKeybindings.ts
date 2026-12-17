import { createMemo } from 'solid-js'
import type { PaletteCommand } from '../components/CommandPalette'
import type { ActiveTab } from '../components/customizations/CustomizationsModal'
import {
  buildKeybindingEntries,
  eventMatchesBinding,
  findBinding,
  type KeybindingActionId,
  type KeybindingOverrides,
} from '../lib/keybindings'
import { OPEN_DIALOG_SELECTOR } from '../lib/overlayState'

interface UseAppKeybindingsOptions {
  customKeybindings: () => KeybindingOverrides
  setCommandPaletteOpen: (open: boolean) => void
  setTerminalOpen: (fn: (prev: boolean) => boolean) => void
  setNewTerminalRequest: (fn: (prev: number) => number) => void
  isSidePanelOpen: () => boolean
  onToggleSidePanel: () => void
  onToggleChangesPanel: () => void
  toggleOverviewPanel: () => void
  setFileSearchOpen: (open: boolean) => void
  setFileFindOpen: (open: boolean) => void
  openCustomizations: (tab?: ActiveTab) => void
  toggleSidebar: () => void
  openFiles: () => string[]
  activeFileIdx: () => number
  closeFile: (idx: number) => void
  triggerRename: (() => void) | undefined
  isStreaming: () => boolean
  createNewSession: (mode?: 'local' | 'worktree', baseBranch?: string) => Promise<void>
  openWorkspace: () => Promise<void>
  openSshWorkspace: () => void
}

export function useAppKeybindings(options: UseAppKeybindingsOptions) {
  const requestFileFind = () => {
    options.setFileFindOpen(false)
    queueMicrotask(() => options.setFileFindOpen(true))
  }

  const paletteCommands = createMemo<PaletteCommand[]>(() => {
    const entries = new Map(
      buildKeybindingEntries(options.customKeybindings()).map((entry) => [entry.id, entry])
    )
    const command = (id: KeybindingActionId, run: () => void): PaletteCommand | null => {
      const entry = entries.get(id)
      if (!entry) return null
      return {
        id,
        label: entry.label,
        description: entry.description,
        keys: entry.keys,
        run,
      }
    }

    return [
      command('newSession', () => void options.createNewSession().catch(() => undefined)),
      command(
        'newWorktreeSession',
        () => void options.createNewSession('worktree').catch(() => undefined)
      ),
      command('openFileSearch', () => {
        options.setFileSearchOpen(true)
      }),
      command('closeFileTab', () => {
        if (options.isSidePanelOpen() && options.openFiles().length > 0) {
          options.closeFile(options.activeFileIdx())
        }
      }),
      command('searchInFile', () => {
        requestFileFind()
      }),
      command('openCustomizations', () => options.openCustomizations()),
      command('openProject', () => void options.openWorkspace()),
      {
        id: 'connectSshWorkspace',
        label: 'Connect SSH workspace…',
        description: 'Add or connect to a workspace on a remote host over SSH',
        keys: '',
        run: () => options.openSshWorkspace(),
      },
      command('renameSession', () => options.triggerRename?.()),
      command('toggleSidebar', () => options.toggleSidebar()),
      command('toggleOverviewPanel', () => options.toggleOverviewPanel()),
      command('toggleGitPanel', () => options.onToggleChangesPanel()),
      command('toggleFileTree', () => options.onToggleSidePanel()),
      command('toggleTerminal', () => {
        options.setTerminalOpen((prev) => !prev)
      }),
      command('newTerminal', () => {
        options.setTerminalOpen(() => true)
        options.setNewTerminalRequest((prev) => prev + 1)
      }),
      {
        id: 'settingsToolsMcp',
        label: 'Settings: Tools & MCP',
        description: 'Manage global MCP servers, codemode, and built-in tools',
        keys: '',
        run: () => options.openCustomizations('extensions'),
      },
      {
        id: 'settingsSkills',
        label: 'Settings: Skills',
        description: 'Browse installed agent skills',
        keys: '',
        run: () => options.openCustomizations('skills'),
      },
      {
        id: 'settingsPrompts',
        label: 'Settings: Prompts',
        description: 'Browse prompt templates',
        keys: '',
        run: () => options.openCustomizations('prompts'),
      },
      {
        id: 'settingsThemes',
        label: 'Settings: Themes',
        description: 'Browse available color themes',
        keys: '',
        run: () => options.openCustomizations('themes'),
      },
      {
        id: 'settingsPi',
        label: 'Settings: Pi Settings',
        description: 'Configure Pi model, compaction, and workspace settings',
        keys: '',
        run: () => options.openCustomizations('settings'),
      },
      {
        id: 'settingsGeneral',
        label: 'Settings: General',
        description: 'Configure appearance, notifications, and network proxy',
        keys: '',
        run: () => options.openCustomizations('general'),
      },
      {
        id: 'settingsKeybindings',
        label: 'Settings: Keybindings',
        description: 'Customize keyboard shortcuts',
        keys: '',
        run: () => options.openCustomizations('keybindings'),
      },
    ].filter((item): item is PaletteCommand => item != null)
  })

  const setupKeydownHandler = (): (() => void) => {
    const onKeyDown = (event: KeyboardEvent) => {
      const activeBindings = buildKeybindingEntries(options.customKeybindings())
      const binding = (actionId: KeybindingActionId) => findBinding(activeBindings, actionId)
      const target = event.target as HTMLElement | null
      const inDialog = Boolean(target?.closest(OPEN_DIALOG_SELECTOR))
      const inTextInput = Boolean(
        target?.closest('input, textarea, select, [contenteditable="true"]')
      )
      const allowFromInput = event.metaKey || event.ctrlKey || event.altKey

      if (eventMatchesBinding(event, binding('openCommandPalette'))) {
        event.preventDefault()
        options.setCommandPaletteOpen(true)
        return
      }
      if (inDialog) return
      if (inTextInput && !allowFromInput && !eventMatchesBinding(event, binding('interruptAgent')))
        return

      if (eventMatchesBinding(event, binding('interruptAgent')) && options.isStreaming()) {
        event.preventDefault()
        void window.openpi.abort()
        return
      }
      if (eventMatchesBinding(event, binding('newSession'))) {
        event.preventDefault()
        void options.createNewSession().catch(() => undefined)
        return
      }
      if (eventMatchesBinding(event, binding('newWorktreeSession'))) {
        event.preventDefault()
        void options.createNewSession('worktree').catch(() => undefined)
        return
      }
      if (eventMatchesBinding(event, binding('toggleTerminal'))) {
        event.preventDefault()
        options.setTerminalOpen((prev) => !prev)
        return
      }
      if (eventMatchesBinding(event, binding('newTerminal'))) {
        event.preventDefault()
        options.setTerminalOpen(() => true)
        options.setNewTerminalRequest((prev) => prev + 1)
        return
      }
      if (eventMatchesBinding(event, binding('toggleSidebar'))) {
        event.preventDefault()
        options.toggleSidebar()
        return
      }
      if (eventMatchesBinding(event, binding('toggleOverviewPanel'))) {
        event.preventDefault()
        options.toggleOverviewPanel()
        return
      }
      if (eventMatchesBinding(event, binding('toggleGitPanel'))) {
        event.preventDefault()
        options.onToggleChangesPanel()
        return
      }
      if (eventMatchesBinding(event, binding('toggleFileTree'))) {
        event.preventDefault()
        options.onToggleSidePanel()
        return
      }
      if (eventMatchesBinding(event, binding('openFileSearch'))) {
        event.preventDefault()
        options.setFileSearchOpen(true)
        return
      }
      if (eventMatchesBinding(event, binding('closeFileTab'))) {
        if (options.isSidePanelOpen() && options.openFiles().length > 0) {
          event.preventDefault()
          options.closeFile(options.activeFileIdx())
        }
        return
      }
      if (eventMatchesBinding(event, binding('searchInFile'))) {
        event.preventDefault()
        requestFileFind()
        return
      }
      if (eventMatchesBinding(event, binding('openCustomizations'))) {
        event.preventDefault()
        options.openCustomizations()
        return
      }
      if (eventMatchesBinding(event, binding('openProject'))) {
        event.preventDefault()
        void options.openWorkspace()
        return
      }
      if (eventMatchesBinding(event, binding('renameSession'))) {
        event.preventDefault()
        options.triggerRename?.()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }

  return {
    paletteCommands,
    setupKeydownHandler,
  }
}
