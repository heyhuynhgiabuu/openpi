import { createSignal } from 'solid-js'
import type { RemoteDeviceRole } from '../ipc'

export interface RuntimeCapabilities {
  isWebMode: boolean
  controlEnabled: boolean
  deviceRole: RemoteDeviceRole
  deviceExpiresAt: string | null
  browserAvailable: boolean
  canRevealFile: boolean
  canCreateWorktree: boolean
  canRunInlineShell: boolean
  canPickNativeWorkspace: boolean
  canManageRemoteHost: boolean
  canManageDevices: boolean
  canUpdateApp: boolean
  canPreviewHtml: boolean
}

export const DESKTOP_RUNTIME_CAPABILITIES: Readonly<RuntimeCapabilities> = {
  isWebMode: false,
  controlEnabled: true,
  deviceRole: 'owner',
  deviceExpiresAt: null,
  browserAvailable: false,
  canRevealFile: true,
  canCreateWorktree: true,
  canRunInlineShell: true,
  canPickNativeWorkspace: true,
  canManageRemoteHost: true,
  canManageDevices: true,
  canUpdateApp: true,
  canPreviewHtml: true,
}

const [capabilities, setCapabilities] = createSignal<RuntimeCapabilities>({
  ...DESKTOP_RUNTIME_CAPABILITIES,
})
const [webCwd, setWebCwd] = createSignal<string | null>(null)

let unpairHandler: (() => void) | null = null

export function runtimeCapabilities(): RuntimeCapabilities {
  return capabilities()
}

export function activeWebCwd(): string | null {
  return webCwd()
}

export function setActiveWebCwd(cwd: string | null): void {
  setWebCwd(cwd)
}

export function setRuntimeCapabilities(patch: Partial<RuntimeCapabilities>): void {
  setCapabilities((prev) => ({ ...prev, ...patch }))
}

export function applyRuntimeCapabilityPatch(caps: {
  readonly controlEnabled: boolean
  readonly deviceRole?: RemoteDeviceRole
  readonly deviceExpiresAt?: string | null
}): void {
  const patch: Partial<RuntimeCapabilities> = { controlEnabled: caps.controlEnabled }
  if (caps.deviceRole !== undefined) {
    patch.deviceRole = caps.deviceRole
    patch.canManageDevices = caps.deviceRole === 'owner'
    patch.canCreateWorktree = caps.deviceRole !== 'viewer'
  }
  if (caps.deviceExpiresAt !== undefined) {
    patch.deviceExpiresAt = caps.deviceExpiresAt
  }
  setRuntimeCapabilities(patch)
}

export function resetRuntimeCapabilities(): void {
  setCapabilities({ ...DESKTOP_RUNTIME_CAPABILITIES })
  setWebCwd(null)
}

export function registerWebUnpairHandler(handler: (() => void) | null): void {
  unpairHandler = handler
}

export function triggerWebUnpair(): void {
  unpairHandler?.()
}
