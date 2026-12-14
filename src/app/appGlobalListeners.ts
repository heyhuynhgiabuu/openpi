/**
 * Global app listeners and persisted-preference loading, registered once when
 * App mounts. Owns the document-level slash-command events that let commands
 * like /resume or /settings open overlays without threading props.
 */

import { onSettled } from 'solid-js'
import type { useAppFileManager } from '../hooks/useAppFileManager'
import type { useAppArchive } from '../hooks/useAppArchive'
import type { useAppKeybindings } from '../hooks/useAppKeybindings'
import type { useAppPrefs } from '../hooks/useAppPrefs'
import type { useOpenPiSession } from '../hooks/useOpenPiSession'

export interface AppGlobalListenerDeps {
  session: ReturnType<typeof useOpenPiSession>
  fileManager: ReturnType<typeof useAppFileManager>
  setCommandPaletteOpen: (value: boolean) => void
  archive: ReturnType<typeof useAppArchive>
  appPrefs: ReturnType<typeof useAppPrefs>
  keybindings: ReturnType<typeof useAppKeybindings>
  setHiddenModels: (value: Set<string>) => void
  setFileFindOpen: (value: boolean) => void
  setHomescreenOpen: (value: boolean) => void
  expandSidebar: () => void
  setCustomizationsOpen: (value: boolean) => void
  setCustomizationsInitialTab: (value: string | undefined) => void
  setConnectProviderOpen: (value: boolean) => void
}

export function registerAppGlobalListeners(deps: AppGlobalListenerDeps): void {
  onSettled(() => {
    // Load persisted prefs
    deps.archive.loadPersistedPrefs()
    window.openpi
      .getPref('hidden_models')
      .then((v) => {
        if (v) {
          try {
            deps.setHiddenModels(new Set(JSON.parse(v) as string[]))
          } catch {
            /* ignore */
          }
        }
      })
      .catch(() => {})

    const removePrefs = deps.appPrefs.setupOnMount()
    const removeKeydown = deps.keybindings.setupKeydownHandler()
    const removeFileFindShortcut = window.openpi.onFileFindShortcut(() => {
      deps.setFileFindOpen(false)
      queueMicrotask(() => deps.setFileFindOpen(true))
    })

    // /resume focuses the sidebar's session search (the resume picker).
    // The Homescreen overlay unmounts the sidebar, so close it first, expand
    // the rail if collapsed, and focus after the remounted input exists —
    // same reach-into-the-DOM pattern as the browser-address focus below.
    const focusSidebarSearchViaEvent = () => {
      deps.setHomescreenOpen(false)
      deps.expandSidebar()
      requestAnimationFrame(() => {
        document.querySelector<HTMLInputElement>('.sidebar-search-input')?.focus()
      })
    }
    document.addEventListener('openpi:focus-sidebar-search', focusSidebarSearchViaEvent)

    // Allow slash commands (e.g. /settings) to open the customizations
    // modal directly to a specific tab. The event detail carries the
    // tab key (e.g. "settings", "extensions", "themes").
    const openCustomizationsViaEvent = (event: Event) => {
      const tab = (event as CustomEvent<{ tab?: string }>).detail?.tab
      if (tab === 'settings' || tab === 'general' || tab === 'keybindings') {
        deps.setCustomizationsInitialTab(tab)
      } else {
        deps.setCustomizationsInitialTab(undefined)
      }
      deps.setCustomizationsOpen(true)
    }
    document.addEventListener('openpi:open-customizations', openCustomizationsViaEvent)

    // Auth-expired cards (and similar surfaces) open the Connect Provider
    // modal; a pending login intent picked up on mount starts the OAuth flow.
    const openConnectProviderViaEvent = () => deps.setConnectProviderOpen(true)
    document.addEventListener('openpi:connect-provider', openConnectProviderViaEvent)

    // Shortcuts forwarded from the Browser guest view (⌘⇧P, ⌘W, ⌘L, ⌘R).
    const removeBrowserShortcut = window.openpi.browser.onBrowserShortcut((shortcut) => {
      switch (shortcut.key) {
        case 'command-palette':
          deps.setCommandPaletteOpen(true)
          break
        case 'close-tab': {
          const tabs = deps.fileManager.openFiles()
          const active = tabs[deps.fileManager.activeFileIdx()]
          if (active !== undefined) deps.fileManager.closeTabById(active)
          break
        }
        case 'focus-url': {
          const input = document.querySelector<HTMLInputElement>('.browser-address')
          input?.focus()
          input?.select()
          break
        }
        // ⌘R/ctrl+r inside the guest reloads the page, not the workbench.
        case 'reload-page':
          void window.openpi.browser.browserHistory('reload').catch(() => undefined)
          break
        default: {
          const neverKey: never = shortcut.key
          void neverKey
        }
      }
    })

    return () => {
      removeBrowserShortcut()
      removePrefs()
      removeKeydown()
      removeFileFindShortcut?.()
      document.removeEventListener('openpi:focus-sidebar-search', focusSidebarSearchViaEvent)
      document.removeEventListener('openpi:open-customizations', openCustomizationsViaEvent)
      document.removeEventListener('openpi:connect-provider', openConnectProviderViaEvent)
    }
  })
}
