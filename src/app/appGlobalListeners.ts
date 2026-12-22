/**
 * Global app listeners and persisted-preference loading, registered once when
 * App mounts. Owns the document-level slash-command events that let commands
 * like /resume or /settings open overlays without threading props.
 */

import { onSettled } from 'solid-js'
import { resolveCustomizationsTab, type ActiveTab } from '../lib/customizationsTabs'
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
  openCustomizations: (tab?: ActiveTab) => void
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
    // the rail if collapsed, and focus after the remounted input exists.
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
      deps.openCustomizations(resolveCustomizationsTab(tab))
    }
    document.addEventListener('openpi:open-customizations', openCustomizationsViaEvent)

    // Auth-expired cards (and similar surfaces) open the Connect Provider
    // modal; a pending login intent picked up on mount starts the OAuth flow.
    const openConnectProviderViaEvent = () => deps.setConnectProviderOpen(true)
    document.addEventListener('openpi:connect-provider', openConnectProviderViaEvent)

    return () => {
      removePrefs()
      removeKeydown()
      removeFileFindShortcut?.()
      document.removeEventListener('openpi:focus-sidebar-search', focusSidebarSearchViaEvent)
      document.removeEventListener('openpi:open-customizations', openCustomizationsViaEvent)
      document.removeEventListener('openpi:connect-provider', openConnectProviderViaEvent)
    }
  })
}
