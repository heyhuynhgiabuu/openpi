/**
 * Global app listeners and persisted-preference loading, registered once when
 * App mounts. Owns the document-level slash-command events that let commands
 * like /resume or /settings open overlays without threading props.
 */

import { onSettled } from 'solid-js'
import type { useAppFileManager } from '../hooks/useAppFileManager'
import { isBrowserTab } from '../lib/previewTabs'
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
  setCustomizationsOpen: (value: boolean) => void
  setCustomizationsInitialTab: (value: string | undefined) => void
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

    // Allow slash commands (e.g. /resume) to open the homescreen
    // overlay without threading a new prop through the entire tree.
    const openHomescreenViaEvent = () => deps.setHomescreenOpen(true)
    document.addEventListener('openpi:open-homescreen', openHomescreenViaEvent)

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

    // Shortcuts forwarded from the Browser guest view (⌘⇧P, ⌘W, ⌘L, Esc).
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
        case 'escape':
          if (deps.fileManager.openFiles().some((tab) => isBrowserTab(tab))) {
            window.openpi.browser.browserHistory('stop').catch(() => undefined)
          }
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
      document.removeEventListener('openpi:open-homescreen', openHomescreenViaEvent)
      document.removeEventListener('openpi:open-customizations', openCustomizationsViaEvent)
    }
  })
}
