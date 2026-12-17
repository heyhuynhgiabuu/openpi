import { createSignal } from 'solid-js'
import type { ActiveTab } from '../components/customizations/CustomizationsModal'

/**
 * Overlay/modal open state for the app shell. Lives outside App.tsx so the
 * root component stays a wiring diagram; behavior is identical to the inline
 * signals it replaces.
 */
export function useAppModals() {
  const [homescreenOpen, setHomescreenOpen] = createSignal(false)
  const [customizationsOpen, setCustomizationsOpen] = createSignal(false)
  const [customizationsInitialTab, setCustomizationsInitialTab] = createSignal<
    ActiveTab | undefined
  >(undefined)
  const [customizationsTabNonce, setCustomizationsTabNonce] = createSignal(0)
  const [commandPaletteOpen, setCommandPaletteOpen] = createSignal(false)
  const [connectProviderOpen, setConnectProviderOpen] = createSignal(false)
  const [manageModelsOpen, setManageModelsOpen] = createSignal(false)
  const [sshModalOpen, setSshModalOpen] = createSignal(false)

  const openCustomizations = (tab?: ActiveTab) => {
    setCustomizationsInitialTab(tab)
    if (tab) setCustomizationsTabNonce((n) => n + 1)
    setCustomizationsOpen(true)
  }

  const closeCustomizations = () => {
    setCustomizationsOpen(false)
    setCustomizationsInitialTab(undefined)
  }

  const connectProviderFromModels = () => {
    setManageModelsOpen(false)
    setConnectProviderOpen(true)
  }

  const openRemoteWorkspace = (workspaceKey: string, onError: (message: string) => void) => {
    setHomescreenOpen(false)
    void window.openpi
      .newSession(workspaceKey)
      .catch((err) => onError(err instanceof Error ? err.message : String(err)))
  }

  return {
    homescreenOpen,
    setHomescreenOpen,
    customizationsOpen,
    setCustomizationsOpen,
    customizationsInitialTab,
    setCustomizationsInitialTab,
    customizationsTabNonce,
    openCustomizations,
    closeCustomizations,
    commandPaletteOpen,
    setCommandPaletteOpen,
    connectProviderOpen,
    setConnectProviderOpen,
    manageModelsOpen,
    setManageModelsOpen,
    sshModalOpen,
    setSshModalOpen,
    connectProviderFromModels,
    openRemoteWorkspace,
  }
}
