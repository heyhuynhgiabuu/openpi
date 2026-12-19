import { createMemo, createSignal, createTrackedEffect, onCleanup } from 'solid-js'
import { INVENTORY_TABS, type ActiveTab } from '../../lib/customizationsTabs'
import type { CustomizationsInventory, CustomizationType } from '../../lib/ipc'
import { getAppearanceState } from '../../lib/useAppearanceState'
import { usePiSettingsState } from './usePiSettingsState'
import { useSettingsSearch } from './useSettingsSearch'

export interface UseCustomizationsModalStateOptions {
  open: () => boolean
  cwd: () => string | null
  initialTab: () => ActiveTab | undefined
  initialTabNonce: () => number | undefined
  onError: (message: string) => void
  onClose: () => void
}

export function useCustomizationsModalState(options: UseCustomizationsModalStateOptions) {
  const [inventory, setInventory] = createSignal<CustomizationsInventory | null>(null)
  const [activeType, setActiveType] = createSignal<ActiveTab>('general')
  const [loading, setLoading] = createSignal(false)
  const [changelogOpen, setChangelogOpen] = createSignal(false)
  const [pendingTrustConfirm, setPendingTrustConfirm] = createSignal(false)
  const [pendingTarget, setPendingTarget] = createSignal<{ id: string; nonce: number } | null>(null)
  const [highlightedSectionId, setHighlightedSectionId] = createSignal<string | null>(null)
  const [soundMenuOpen, setSoundMenuOpen] = createSignal(false)
  let closeSoundMenuFn: (() => void) | null = null
  let contentEl: HTMLElement | undefined
  let inventoryReqId = 0
  let targetNonce = 0
  let highlightTimer: ReturnType<typeof setTimeout> | undefined
  let skipNextScrollReset = false

  const piSettings = usePiSettingsState({
    cwd: options.cwd,
    onError: options.onError,
  })

  const search = useSettingsSearch({
    activeType,
    onBeforeJump: () => {
      void piSettings.flushPendingSave()
    },
    onSelectTab: (tab) => {
      skipNextScrollReset = tab !== activeType()
      setActiveType(tab)
    },
    getContentEl: () => contentEl,
    onSetPendingTarget: (id) => setPendingTarget({ id, nonce: ++targetNonce }),
  })

  const loadInventory = async () => {
    const req = ++inventoryReqId
    setLoading(true)
    try {
      const next = await window.openpi.getCustomizations()
      if (req === inventoryReqId) setInventory(next)
    } catch (err) {
      if (req === inventoryReqId) options.onError(err instanceof Error ? err.message : String(err))
    } finally {
      if (req === inventoryReqId) setLoading(false)
    }
  }

  createTrackedEffect(() => {
    const isOpen = options.open()
    void options.cwd()
    if (!isOpen) return
    search.setSearchQuery('')
    const timer = window.setTimeout(() => {
      void loadInventory()
      void piSettings.load()
    }, 0)
    return () => window.clearTimeout(timer)
  })

  createTrackedEffect(() => {
    void options.initialTabNonce()
    const tab = options.initialTab()
    if (options.open() && tab) {
      search.setSearchQuery('')
      setActiveType(tab)
    }
  })

  createTrackedEffect(() => {
    const tab = activeType()
    if (!options.open()) return
    if (skipNextScrollReset) {
      skipNextScrollReset = false
      return
    }
    queueMicrotask(() => {
      if (activeType() !== tab) return
      contentEl?.scrollTo({ top: 0, left: 0 })
    })
  })

  createTrackedEffect(() => {
    const target = pendingTarget()
    if (!target || !options.open()) return
    const container = contentEl
    if (!container) return

    let disposed = false
    const tryScroll = (): boolean => {
      if (disposed) return true
      const el = container.querySelector<HTMLElement>(`[data-setting-section="${target.id}"]`)
      if (!el) return false
      const reduceMotion =
        getAppearanceState().reduceMotion ||
        (typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      el.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' })
      setHighlightedSectionId(target.id)
      if (highlightTimer) clearTimeout(highlightTimer)
      highlightTimer = setTimeout(() => setHighlightedSectionId(null), 1600)
      setPendingTarget(null)
      return true
    }

    if (tryScroll()) return
    const observer = new MutationObserver(() => {
      if (tryScroll()) {
        observer.disconnect()
        clearTimeout(timeout)
      }
    })
    observer.observe(container, { childList: true, subtree: true })
    const timeout = setTimeout(() => {
      observer.disconnect()
      setPendingTarget(null)
    }, 2000)

    return () => {
      disposed = true
      observer.disconnect()
      clearTimeout(timeout)
    }
  })

  onCleanup(() => {
    if (highlightTimer) clearTimeout(highlightTimer)
  })

  const selectTab = (tab: ActiveTab) => {
    search.setSearchQuery('')
    setPendingTarget(null)
    void piSettings.flushPendingSave()
    setActiveType(tab)
  }

  const handleClose = () => {
    void piSettings.flushPendingSave()
    search.setSearchQuery('')
    setPendingTarget(null)
    closeSoundMenuFn?.()
    options.onClose()
  }

  const handleEscapeKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return
    if (soundMenuOpen()) {
      closeSoundMenuFn?.()
      event.preventDefault()
      return
    }
    if (search.searchQuery().trim().length > 0) {
      search.setSearchQuery('')
      event.preventDefault()
    }
  }

  const registerSoundMenu = (closer: (() => void) | null) => {
    closeSoundMenuFn = closer
    if (!closer) setSoundMenuOpen(false)
  }

  const counts = createMemo(() => {
    const next: Record<CustomizationType, number> = {
      extensions: 0,
      skills: 0,
      prompts: 0,
      themes: 0,
      packages: 0,
    }
    for (const item of inventory()?.items ?? []) {
      if (item.type !== 'extensions') next[item.type] += 1
    }
    next.extensions = inventory()?.mcpStatus?.servers.length ?? 0
    return next
  })

  const activeItems = createMemo(() => {
    const tab = activeType()
    if (!INVENTORY_TABS.has(tab)) return []
    return (inventory()?.items ?? []).filter((item) => item.type === tab)
  })

  const projectExtensions = createMemo(() =>
    (inventory()?.items ?? []).filter(
      (item) => item.type === 'extensions' && item.scope === 'project'
    )
  )

  const projectTrustItems = createMemo(() => inventory()?.projectTrustItems ?? [])
  const hasProjectTrustConfig = createMemo(
    () => projectExtensions().length > 0 || projectTrustItems().length > 0
  )
  const themeItems = createMemo(() =>
    (inventory()?.items ?? []).filter((item) => item.type === 'themes')
  )
  const diagnostics = createMemo(() => inventory()?.diagnostics ?? [])
  const trustBannerVisible = createMemo(
    () => hasProjectTrustConfig() && inventory()?.workspaceTrusted === false
  )

  const trustWorkspace = async () => {
    const cwd = options.cwd()
    if (!cwd) return
    if (hasProjectTrustConfig() && !pendingTrustConfirm()) {
      setPendingTrustConfirm(true)
      return
    }
    setPendingTrustConfirm(false)
    try {
      await window.openpi.setWorkspaceTrust(cwd, true)
      await loadInventory()
    } catch (err) {
      options.onError(err instanceof Error ? err.message : String(err))
    }
  }

  return {
    inventory,
    activeType,
    loading,
    changelogOpen,
    setChangelogOpen,
    ...search,
    pendingTarget,
    highlightedSectionId,
    piSettings,
    counts,
    activeItems,
    projectExtensions,
    projectTrustItems,
    themeItems,
    diagnostics,
    trustBannerVisible,
    pendingTrustConfirm,
    setPendingTrustConfirm,
    setContentEl: (el: HTMLElement | undefined) => {
      contentEl = el
    },
    loadInventory,
    selectTab,
    handleClose,
    handleEscapeKeyDown,
    setSoundMenuOpen,
    registerSoundMenu,
    trustWorkspace,
  }
}
