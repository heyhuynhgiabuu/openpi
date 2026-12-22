import type { Context } from '@earendil-works/chord/context'
import type { Harness } from '@earendil-works/pi-durable'
import {
  DEFAULT_PERMISSION_MODE,
  type ConversationPermissionState,
  type PermissionMode,
  type PermissionScope,
} from '../../../src/lib/permissionTypes'
import type { PermissionStore } from '../../services/permissionStore'
import {
  grantConversationPermission,
  readConversationPolicy,
  setConversationModeOverride,
  setTurnSkipPreApply,
  type PolicyGrantMeta,
} from './policyDoc'

export { installPolicyAndReviewExtensions } from './multiHarnessTools'

export interface HarnessPermissionController {
  getConversationPermission(
    conversationId: number,
    isRemote: boolean
  ): Promise<ConversationPermissionState>
  setConversationPermissionMode(
    conversationId: number,
    mode: PermissionMode | null,
    isRemote: boolean
  ): Promise<ConversationPermissionState>
  clearTurnSkipPreApply(conversationId: number): Promise<void>
  onGrantConversation(conversationId: number, grant: PolicyGrantMeta): Promise<void>
  onGrantAlways(grant: PolicyGrantMeta): Promise<void>
  onSkipPreApplyTurn(conversationId: number): Promise<void>
}

export function createHarnessPermissionController(deps: {
  getHarness: () => Harness | null
  permissionStore?: PermissionStore
  resolveOwnerRootId?: (conversationId: number, ctx: Context) => Promise<number | undefined>
  ctx: Context
}): HarnessPermissionController {
  const defaultModeFor = (scope: PermissionScope): PermissionMode =>
    deps.permissionStore?.getDefaultMode(scope) ?? DEFAULT_PERMISSION_MODE

  const toState = (
    conversationId: number,
    scope: PermissionScope,
    overrideMode: PermissionMode | null,
    defaultMode: PermissionMode
  ): ConversationPermissionState => ({
    conversationId,
    scope,
    effectiveMode: overrideMode ?? defaultMode,
    overrideMode,
    defaultMode,
  })

  return {
    async getConversationPermission(
      conversationId: number,
      isRemote: boolean
    ): Promise<ConversationPermissionState> {
      const scope: PermissionScope = isRemote ? 'remote' : 'local'
      const defaultMode = defaultModeFor(scope)
      const harness = deps.getHarness()
      if (!harness) return toState(conversationId, scope, null, defaultMode)
      const doc = await readConversationPolicy(
        harness,
        conversationId,
        deps.ctx,
        deps.resolveOwnerRootId
      )
      const overrideMode = doc.modeOverride ?? null
      const effectiveDefault: PermissionMode =
        doc.presetBounds?.readonly === true && defaultMode === 'yolo' ? 'scoped' : defaultMode
      return toState(conversationId, scope, overrideMode, effectiveDefault)
    },

    async setConversationPermissionMode(
      conversationId: number,
      mode: PermissionMode | null,
      isRemote: boolean
    ): Promise<ConversationPermissionState> {
      const scope: PermissionScope = isRemote ? 'remote' : 'local'
      const defaultMode = defaultModeFor(scope)
      const normalized = mode === defaultMode ? null : mode
      const harness = deps.getHarness()
      if (harness) {
        await setConversationModeOverride(harness, conversationId, normalized, deps.ctx)
      }
      return toState(conversationId, scope, normalized, defaultMode)
    },

    async clearTurnSkipPreApply(conversationId: number): Promise<void> {
      const harness = deps.getHarness()
      if (!harness) return
      await setTurnSkipPreApply(harness, conversationId, false, deps.ctx).catch(() => undefined)
    },

    async onGrantConversation(conversationId: number, grant: PolicyGrantMeta): Promise<void> {
      const harness = deps.getHarness()
      if (harness) {
        await grantConversationPermission(harness, conversationId, grant, deps.ctx)
      }
    },

    async onGrantAlways(grant: PolicyGrantMeta): Promise<void> {
      if (!deps.permissionStore) return
      switch (grant.kind) {
        case 'origin':
          await deps.permissionStore.addRule({
            scope: grant.scope,
            category: 'browser_url',
            action: 'allow',
            pattern: grant.origin,
          })
          return
        case 'web_host':
          await deps.permissionStore.addRule({
            scope: 'local',
            category: 'network_host',
            action: 'allow',
            pattern: grant.host,
          })
          return
        case 'mcp_tool':
          await deps.permissionStore.addRule({
            scope: grant.scope,
            category: 'mcp_tool',
            action: 'allow',
            pattern: grant.toolName,
          })
          return
        case 'file_read':
        case 'file_write':
          await deps.permissionStore.addRule({
            scope: grant.scope,
            category: grant.kind,
            action: 'allow',
            pattern: grant.path,
          })
          return
        default: {
          const exhaustive: never = grant
          return exhaustive
        }
      }
    },

    async onSkipPreApplyTurn(conversationId: number): Promise<void> {
      const harness = deps.getHarness()
      if (harness) await setTurnSkipPreApply(harness, conversationId, true, deps.ctx)
    },
  }
}
