import { createMemo, createSignal, createTrackedEffect, onSettled } from 'solid-js'
import type { ModelInfo } from '../../lib/ipc'

export function useComposerDropdowns(opts: {
  models: () => ModelInfo[]
  setSlashOpen: (open: boolean) => void
  setSkillOpen: (open: boolean) => void
}) {
  const [modelOpen, setModelOpen] = createSignal(false)
  const [modelSearch, setModelSearch] = createSignal('')
  const [thinkingOpen, setThinkingOpen] = createSignal(false)
  const [pickerOpen, setPickerOpen] = createSignal(false)
  const [permissionOpen, setPermissionOpen] = createSignal(false)

  let modelRef: HTMLDivElement | undefined
  let modelSearchRef: HTMLInputElement | undefined
  let thinkingRef: HTMLDivElement | undefined
  let pickerRef: HTMLDivElement | undefined
  let permissionRef: HTMLDivElement | undefined

  // Allow external callers (e.g. /model slash command) to open the
  // model picker without threading state through the whole tree.
  onSettled(() => {
    const onOpen = () => {
      setModelOpen(true)
      setThinkingOpen(false)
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
    if (!modelOpen() && !thinkingOpen() && !pickerOpen() && !permissionOpen()) return

    const close = (e: MouseEvent) => {
      if (!modelRef?.contains(e.target as Node)) {
        setModelOpen(false)
        setModelSearch('')
      }
      if (!thinkingRef?.contains(e.target as Node)) setThinkingOpen(false)
      if (!pickerRef?.contains(e.target as Node)) setPickerOpen(false)
      if (!permissionRef?.contains(e.target as Node)) setPermissionOpen(false)
    }

    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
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
    thinkingOpen,
    setThinkingOpen,
    pickerOpen,
    setPickerOpen,
    permissionOpen,
    setPermissionOpen,
    filteredModels,
    getModelSearchRef: () => modelSearchRef,
    setModelRef: (el: HTMLDivElement) => {
      modelRef = el
    },
    setThinkingRef: (el: HTMLDivElement) => {
      thinkingRef = el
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
      setThinkingOpen(false)
      setPermissionOpen(false)
    },
    toggleModel: () => {
      setModelOpen((v) => !v)
      setThinkingOpen(false)
      setPickerOpen(false)
      setPermissionOpen(false)
    },
    closeModel: () => {
      setModelOpen(false)
      setModelSearch('')
    },
    toggleThinking: () => {
      setThinkingOpen((v) => !v)
      setModelOpen(false)
      setPickerOpen(false)
      setPermissionOpen(false)
    },
    togglePermission: () => {
      setPermissionOpen((v) => !v)
      setModelOpen(false)
      setThinkingOpen(false)
      setPickerOpen(false)
    },
  }
}
