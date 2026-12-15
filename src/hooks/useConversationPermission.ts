import { createSignal, createTrackedEffect, onCleanup } from 'solid-js'
import {
  DEFAULT_PERMISSION_MODE,
  type ConversationPermissionState,
  type PermissionMode,
} from '../lib/permissionTypes'

const FALLBACK_STATE: ConversationPermissionState = {
  conversationId: null,
  scope: 'local',
  effectiveMode: DEFAULT_PERMISSION_MODE,
  overrideMode: null,
  defaultMode: DEFAULT_PERMISSION_MODE,
}

export function useConversationPermission(deps: {
  sessionKey: () => string | null | undefined
  cwd: () => string | null
}) {
  const [state, setState] = createSignal<ConversationPermissionState>(FALLBACK_STATE)
  let requestSeq = 0

  const refresh = () => {
    const api = window.openpi as Partial<typeof window.openpi> | undefined
    if (!api?.getConversationPermission) return
    const seq = ++requestSeq
    void api
      .getConversationPermission()
      .then((next) => {
        if (seq === requestSeq && next) setState(next)
      })
      .catch(() => undefined)
  }

  createTrackedEffect(() => {
    // Re-query when active conversation or workspace locality changes.
    deps.sessionKey()
    deps.cwd()
    refresh()
  })

  const api = window.openpi as Partial<typeof window.openpi> | undefined
  const unsub = api?.onPermissionsChanged?.(() => refresh())
  if (unsub) onCleanup(unsub)

  const setMode = (mode: PermissionMode) => {
    const current = state()
    const nextOverride = mode === current.defaultMode ? null : mode
    const seq = ++requestSeq
    setState({
      ...current,
      effectiveMode: mode,
      overrideMode: nextOverride,
    })
    const openpi = window.openpi as Partial<typeof window.openpi> | undefined
    if (!openpi?.setConversationPermissionMode) return
    void openpi
      .setConversationPermissionMode(nextOverride)
      .then((updated) => {
        if (seq === requestSeq && updated) setState(updated)
      })
      .catch(() => {
        if (seq === requestSeq) refresh()
      })
  }

  return { state, setMode }
}
