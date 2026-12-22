import {
  DEFAULT_PERMISSION_MODE,
  type ConversationPermissionState,
  type PermissionMode,
} from '../../src/lib/permissionTypes'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { PermissionStore } from '../services/permissionStore'
import type { ActiveDurableContext } from './durableMainCommands'

export function createPendingPermissionController(deps: {
  getActive: () => ActiveDurableContext | null
  getHarness: () => Promise<MultiDurableHarness>
  permissionStore?: PermissionStore
}) {
  const pendingByCwd = new Map<string, PermissionMode>()

  const fallbackState = (cwd: string | null): ConversationPermissionState => {
    const scope = cwd && isRemoteWorkspaceKey(cwd) ? 'remote' : 'local'
    const defaultMode = deps.permissionStore?.getDefaultMode(scope) ?? DEFAULT_PERMISSION_MODE
    const pending = cwd ? (pendingByCwd.get(cwd) ?? null) : null
    const overrideMode = pending && pending !== defaultMode ? pending : null
    return {
      conversationId: null,
      scope,
      effectiveMode: overrideMode ?? defaultMode,
      overrideMode,
      defaultMode,
    }
  }

  return {
    consumePendingMode(cwd: string, workspacePath?: string): PermissionMode | null {
      const direct = pendingByCwd.get(cwd)
      if (direct) {
        pendingByCwd.delete(cwd)
        return direct
      }
      if (workspacePath) {
        const wsMode = pendingByCwd.get(workspacePath)
        if (wsMode) {
          pendingByCwd.delete(workspacePath)
          return wsMode
        }
      }
      return null
    },
    async getActive(fallbackCwd?: string | null): Promise<ConversationPermissionState | null> {
      const active = deps.getActive()
      if (active) {
        const harness = await deps.getHarness().catch(() => null)
        return harness?.getConversationPermission(active.conversationId) ?? null
      }
      return fallbackCwd ? fallbackState(fallbackCwd) : null
    },
    async setActiveMode(
      mode: PermissionMode | null,
      fallbackCwd?: string | null
    ): Promise<ConversationPermissionState | null> {
      const active = deps.getActive()
      if (active) {
        const harness = await deps.getHarness().catch(() => null)
        return harness?.setConversationPermissionMode(active.conversationId, mode) ?? null
      }
      if (!fallbackCwd) return null
      const scope = isRemoteWorkspaceKey(fallbackCwd) ? 'remote' : 'local'
      const defaultMode = deps.permissionStore?.getDefaultMode(scope) ?? DEFAULT_PERMISSION_MODE
      if (mode === null || mode === defaultMode) {
        pendingByCwd.delete(fallbackCwd)
      } else {
        pendingByCwd.set(fallbackCwd, mode)
      }
      return fallbackState(fallbackCwd)
    },
    clear(): void {
      pendingByCwd.clear()
    },
  }
}
