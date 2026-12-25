import { createMemo, createSignal, createTrackedEffect, onSettled } from 'solid-js'
import type { ModelInfo } from '../../lib/ipc'

export function useComposerDropdowns(opts: {
  models: () => ModelInfo[]
  setSlashOpen: (open: boolean) => void
  setSkillOpen: (open: boolean) => void
}) {
  const [modelOpen, setModelOpen] = createSignal(false)
  const [modelSearch, setModelSearch] = createSignal('')
  const [pickerOpen, setPickerOpen] = createSignal(false)
  const [permissionOpen, setPermissionOpen] = createSignal(false)

  let modelRef: HTMLDivElement | undefined
  let modelSearchRef: HTMLInputElement | undefined
  let pickerRef: HTMLDivElement | undefined
  let permissionRef: HTMLDivElement | undefined

  // Allow external callers (e.g. /model slash command) to open the
  // model picker without threading state through the whole tree.
  onSettled(() => {
    const onOpen = () => {
      setModelOpen(true)
      setPickerOpen(false)
      setPermissionOpen(false)
      opts.setSlashOpen(false)
      opts.setSkillOpen(false)
      setTimeout(() => modelSearchRef?.focus(), 30)
    }
    document.addEventListener('openpi:open-model-picker', onOpen)
    return () => document.removeEventListener('openpi:open-model-picker', onOpen)
  })

  createTrackedEffect(() => {
    if (!modelOpen() && !pickerOpen() && !permissionOpen()) return

    const close = (e: PointerEvent) => {
      if (!modelRef?.contains(e.target as Node)) {
        setModelOpen(false)
        setModelSearch('')
      }
      if (!pickerRef?.contains(e.target as Node)) setPickerOpen(false)
      if (!permissionRef?.contains(e.target as Node)) setPermissionOpen(false)
    }

    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  })

  const filteredModels = createMemo(() => {
    const q = modelSearch().trim().toLowerCase()
    const all = opts.models()
    if (!q) return all
    return all.filter(
      (m) => m.name.toLowerCase().includes(q) || m.provider.toLowerCase().includes(q)
    )
  })

  return {
    modelOpen,
    setModelOpen,
    modelSearch,
    setModelSearch,
    pickerOpen,
    setPickerOpen,
    permissionOpen,
    setPermissionOpen,
    filteredModels,
    getModelSearchRef: () => modelSearchRef,
    setModelRef: (el: HTMLDivElement) => {
      modelRef = el
    },
    setPickerRef: (el: HTMLDivElement) => {
      pickerRef = el
    },
    setPermissionRef: (el: HTMLDivElement) => {
      permissionRef = el
    },
    togglePicker: () => {
      setPickerOpen((v) => !v)
      setModelOpen(false)
      setPermissionOpen(false)
    },
    toggleModel: () => {
      setModelOpen((v) => !v)
      setPickerOpen(false)
      setPermissionOpen(false)
    },
    closeModel: () => {
      setModelOpen(false)
      setModelSearch('')
    },
    togglePermission: () => {
      setPermissionOpen((v) => !v)
      setModelOpen(false)
      setPickerOpen(false)
    },
  }
}
