import type { Context } from '@earendil-works/chord/context'
import {
  defineExtension,
  hook,
  ToolTask,
  type DocumentReader,
  type Harness,
  type Registry,
} from '@earendil-works/pi-durable'
import {
  DEFAULT_PERMISSION_MODE,
  type ConversationPermissionState,
  type PermissionMode,
  type PermissionScope,
} from '../../../src/lib/permissionTypes'
import type { BrowserAgentBridge } from '../../services/browser/browserAgentBridge'
import { matchPermissionRule, type PermissionStore } from '../../services/permissionStore'
import type { MultiDurableHarnessOptions } from './multiHarnessTypes'
import { policyToolHooks } from './policy'
import {
  grantConversationPermission,
  readConversationPolicy,
  setConversationModeOverride,
  setTurnSkipPreApply,
  type ConversationPolicyState,
  type PolicyGrantMeta,
} from './policyDoc'
import { reviewToolHooks, type RemoteReviewReadResult } from './review'
import type { DurableUiGateHookBridge } from './uiGate'

export function installPolicyAndReviewExtensions(params: {
  registry: Registry
  options: MultiDurableHarnessOptions
  hookBridge: DurableUiGateHookBridge
  resolveToolContext: (
    conversationId: number,
    read: DocumentReader,
    hookCtx: Context
  ) => Promise<{ workspacePath: string | null; isRemote: boolean }>
  canonicalizeRemotePath: (
    conversationId: number,
    remotePath: string,
    hookCtx: Context
  ) => Promise<string | null>
  readRemoteFile: (
    conversationId: number,
    filePath: string,
    signal?: AbortSignal,
    hookCtx?: Context
  ) => Promise<RemoteReviewReadResult | null>
  onPolicyDocRead?: (conversationId: number, doc: ConversationPolicyState) => void
  resolveOwnerRootId?: (conversationId: number, ctx: Context) => Promise<number | undefined>
}): void {
  const {
    registry,
    options,
    hookBridge,
    resolveToolContext,
    canonicalizeRemotePath,
    readRemoteFile,
    onPolicyDocRead,
    resolveOwnerRootId,
  } = params
  const unifiedReview = options.review
    ? {
        ...options.review,
        durableGate: hookBridge,
        resolveReviewContext: resolveToolContext,
        readRemoteFile,
      }
    : undefined

  if (options.policy !== false) {
    const wiring = typeof options.policy === 'object' ? options.policy : {}
    registry.install(
      defineExtension({
        name: 'openpi.policy',
        hooks: [
          hook(
            ToolTask,
            policyToolHooks({
              ...wiring,
              durableGate: hookBridge,
              userAgentDir: options.userAgentDir,
              requireWorkspaceScope: true,
              resolvePolicyContext: resolveToolContext,
              canonicalizeRemotePath,
              permissionStore: options.permissionStore,
              review: unifiedReview,
              gateBrowserNavigation: Boolean(options.browserAgent && options.tools !== false),
              onPolicyDocRead,
              resolveOwnerRootId,
            })
          ),
        ],
      })
    )
  } else if (unifiedReview) {
    registry.install(
      defineExtension({
        name: 'openpi.review',
        hooks: [hook(ToolTask, reviewToolHooks(unifiedReview))],
      })
    )
  }
}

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
  syncFromPolicyDoc(conversationId: number, doc: ConversationPolicyState): void
  onGrantConversation(conversationId: number, grant: PolicyGrantMeta): Promise<void>
  onGrantAlways(grant: PolicyGrantMeta): Promise<void>
  onSkipPreApplyTurn(conversationId: number): Promise<void>
  attachBrowserBridge(bridge: BrowserAgentBridge | null): void
}

export function createHarnessPermissionController(deps: {
  getHarness: () => Harness | null
  permissionStore?: PermissionStore
  getBrowserBridge?: () => BrowserAgentBridge | null
  resolveOwnerRootId?: (conversationId: number, ctx: Context) => Promise<number | undefined>
  ctx: Context
}): HarnessPermissionController {
  const modeCache = new Map<number, PermissionMode | null>()
  const conversationOrigins = new Map<number, Set<string>>()
  const childrenByRoot = new Map<number, Set<number>>()

  const trackChild = (rootId: number, childId: number): void => {
    if (rootId === childId) return
    let set = childrenByRoot.get(rootId)
    if (!set) childrenByRoot.set(rootId, (set = new Set()))
    set.add(childId)
  }

  const recordOrigin = (conversationId: number, origin: string): void => {
    let set = conversationOrigins.get(conversationId)
    if (!set) conversationOrigins.set(conversationId, (set = new Set()))
    set.add(origin)
  }

  const defaultModeFor = (scope: PermissionScope): PermissionMode =>
    deps.permissionStore?.getDefaultMode(scope) ?? DEFAULT_PERMISSION_MODE

  const effectiveModeSync = (conversationId: number, scope: PermissionScope): PermissionMode =>
    modeCache.get(conversationId) ?? defaultModeFor(scope)

  const attachBrowserBridge = (bridge: BrowserAgentBridge | null): void => {
    if (!bridge?.setOriginPolicy) return
    const rules = () => deps.permissionStore?.listRules('local') ?? []
    bridge.setOriginPolicy({
      isDenied: (_id, origin) =>
        matchPermissionRule(rules(), 'local', 'browser_url', origin) === 'deny',
      requiresAsk: (_id, origin) =>
        matchPermissionRule(rules(), 'local', 'browser_url', origin) === 'ask',
      isAllowed(conversationId, origin) {
        const matched = matchPermissionRule(rules(), 'local', 'browser_url', origin)
        if (matched === 'deny' || matched === 'ask') return false
        if (matched === 'allow') return true
        if (conversationOrigins.get(conversationId)?.has(origin)) return true
        return effectiveModeSync(conversationId, 'local') === 'yolo'
      },
    })
  }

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
      if (doc.rootConversationId !== undefined) trackChild(doc.rootConversationId, conversationId)
      const effectiveDefault: PermissionMode =
        doc.presetBounds?.readonly === true && defaultMode === 'yolo' ? 'scoped' : defaultMode
      modeCache.set(conversationId, overrideMode)
      for (const origin of doc.allowedOrigins ?? []) recordOrigin(conversationId, origin)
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
      modeCache.set(conversationId, normalized)
      for (const childId of childrenByRoot.get(conversationId) ?? []) {
        modeCache.set(childId, normalized)
      }
      return toState(conversationId, scope, normalized, defaultMode)
    },

    async clearTurnSkipPreApply(conversationId: number): Promise<void> {
      const harness = deps.getHarness()
      if (!harness) return
      await setTurnSkipPreApply(harness, conversationId, false, deps.ctx).catch(() => undefined)
    },

    syncFromPolicyDoc(conversationId: number, doc: ConversationPolicyState): void {
      if (doc.rootConversationId !== undefined) trackChild(doc.rootConversationId, conversationId)
      modeCache.set(conversationId, doc.modeOverride ?? null)
      if (doc.allowedOrigins?.length) {
        for (const origin of doc.allowedOrigins) recordOrigin(conversationId, origin)
      }
    },

    async onGrantConversation(conversationId: number, grant: PolicyGrantMeta): Promise<void> {
      const harness = deps.getHarness()
      if (harness) {
        await grantConversationPermission(harness, conversationId, grant, deps.ctx)
      }
      if (grant.kind === 'origin') {
        recordOrigin(conversationId, grant.origin)
        for (const childId of childrenByRoot.get(conversationId) ?? []) {
          recordOrigin(childId, grant.origin)
        }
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

    attachBrowserBridge,
  }
}
