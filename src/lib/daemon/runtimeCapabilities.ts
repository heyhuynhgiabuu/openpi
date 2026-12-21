import { createSignal } from 'solid-js'

export interface RuntimeCapabilities {
  isWebMode: boolean
  controlEnabled: boolean
  browserAvailable: boolean
  canRevealFile: boolean
  canPickNativeWorkspace: boolean
  canManageRemoteHost: boolean
  canUpdateApp: boolean
  canPreviewHtml: boolean
}

export const DESKTOP_RUNTIME_CAPABILITIES: Readonly<RuntimeCapabilities> = {
  isWebMode: false,
  controlEnabled: true,
  browserAvailable: true,
  canRevealFile: true,
  canPickNativeWorkspace: true,
  canManageRemoteHost: true,
  canUpdateApp: true,
  canPreviewHtml: true,
}

const [capabilities, setCapabilities] = createSignal<RuntimeCapabilities>({
  ...DESKTOP_RUNTIME_CAPABILITIES,
})

let unpairHandler: (() => void) | null = null

export function runtimeCapabilities(): RuntimeCapabilities {
  return capabilities()
}

export function setRuntimeCapabilities(patch: Partial<RuntimeCapabilities>): void {
  setCapabilities((prev) => ({ ...prev, ...patch }))
}

export function resetRuntimeCapabilities(): void {
  setCapabilities({ ...DESKTOP_RUNTIME_CAPABILITIES })
}

export function registerWebUnpairHandler(handler: (() => void) | null): void {
  unpairHandler = handler
}

export function triggerWebUnpair(): void {
  unpairHandler?.()
}
