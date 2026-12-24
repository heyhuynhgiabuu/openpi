import type { Context } from '@earendil-works/chord/context'
import {
  defineDoc,
  type ConversationRecord,
  type DocumentReader,
  type Harness,
  type Tx,
} from '@earendil-works/pi-durable'
import type { PermissionMode, PermissionScope } from '../../../src/lib/permissionTypes'
import { conversationIdOf } from './ids'
import type { SubagentPolicyBounds } from './subagentPolicy'

const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32'

/**
 * Durable per-conversation permission overrides and session-scoped grants.
 * Uses `type` (not `interface`) because `defineDoc<T extends JsonObject>` requires
 * index-signature compatibility with `JsonObject`.
 */
export type ConversationPolicyState = {
  /** Root parent conversation ID for task-owned subagents (live source of truth for `modeOverride`). */
  rootConversationId?: number
  modeOverride?: PermissionMode
  allowedOrigins?: string[]
  allowedWebHosts?: string[]
  allowedMcpTools?: string[]
  allowedReadPaths?: string[]
  allowedWritePaths?: string[]
  skipPreApplyReview?: boolean
  /** Immutable out-of-band capability ceiling persisted for preset-backed subagents. */
  presetBounds?: SubagentPolicyBounds
}

export type TurnPolicyState = {
  skipPreApplyReview?: boolean
}

export type PolicyGrantMeta =
  | { kind: 'origin'; origin: string; scope: PermissionScope }
  | { kind: 'web_host'; host: string; scope: PermissionScope }
  | { kind: 'mcp_tool'; toolName: string; scope: PermissionScope }
  | { kind: 'file_read'; path: string; scope: PermissionScope }
  | { kind: 'file_write'; path: string; scope: PermissionScope }

export const ConversationPolicyDoc = defineDoc<ConversationPolicyState>({
  kind: 'openpi.policy.conversation',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'current',
  initial: () => ({}),
  checkpointWhen: () => false,
})

/** Turn-scoped pre-apply skip flag (`fork: 'initial'` so forks never inherit it). */
export const TurnPolicyDoc = defineDoc<TurnPolicyState>({
  kind: 'openpi.policy.turn',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({}),
  checkpointWhen: () => false,
})

function appendUnique(list: string[] | undefined, value: string): string[] {
  if (!list) return [value]
  return list.includes(value) ? list : [...list, value]
}

function unionLists(a?: readonly string[], b?: readonly string[]): string[] | undefined {
  if (!a?.length) return b?.length ? [...b] : undefined
  if (!b?.length) return [...a]
  const out = [...a]
  for (const item of b) if (!out.includes(item)) out.push(item)
  return out
}

/**
 * Link task-owned subagents to their root parent conversation so `modeOverride` changes on the
 * parent propagate live on the child's next tool call (surviving restarts).
 * Forks are independent sessions and inherit `ConversationPolicyDoc` via `fork: 'current'`.
 */
export async function inheritConversationPolicyOnCreate(
  tx: Tx,
  conversation: ConversationRecord
): Promise<ConversationPolicyState | null> {
  const parentId = conversation.owner?.conversationId
  if (parentId !== undefined) {
    // Task-owned fork: `ConversationPolicyDoc` already forked from parent (`fork: 'current'`), and
    // pi-durable forbids touching parent current-policy docs inside the fork transaction.
    if (conversation.parent?.conversationId === parentId) {
      const draft = await tx.doc(ConversationPolicyDoc, conversation.id)
      const rootId = draft.rootConversationId ?? Number(parentId)
      draft.rootConversationId = rootId
      return {
        rootConversationId: rootId,
        modeOverride: draft.modeOverride,
        allowedOrigins: draft.allowedOrigins ? [...draft.allowedOrigins] : undefined,
        allowedWebHosts: draft.allowedWebHosts ? [...draft.allowedWebHosts] : undefined,
        allowedMcpTools: draft.allowedMcpTools ? [...draft.allowedMcpTools] : undefined,
        allowedReadPaths: draft.allowedReadPaths ? [...draft.allowedReadPaths] : undefined,
        allowedWritePaths: draft.allowedWritePaths ? [...draft.allowedWritePaths] : undefined,
      }
    }
    const parentDoc = await tx.doc(ConversationPolicyDoc, parentId)
    const rootId = parentDoc.rootConversationId ?? Number(parentId)
    const rootDoc =
      rootId === Number(parentId)
        ? parentDoc
        : await tx.doc(ConversationPolicyDoc, conversationIdOf(rootId))

    const draft = await tx.doc(ConversationPolicyDoc, conversation.id)
    draft.rootConversationId = rootId
    if (rootDoc.allowedOrigins?.length) draft.allowedOrigins = [...rootDoc.allowedOrigins]
    if (rootDoc.allowedWebHosts?.length) draft.allowedWebHosts = [...rootDoc.allowedWebHosts]
    if (rootDoc.allowedMcpTools?.length) draft.allowedMcpTools = [...rootDoc.allowedMcpTools]
    if (rootDoc.allowedReadPaths?.length) draft.allowedReadPaths = [...rootDoc.allowedReadPaths]
    if (rootDoc.allowedWritePaths?.length) draft.allowedWritePaths = [...rootDoc.allowedWritePaths]
    return {
      rootConversationId: rootId,
      modeOverride: rootDoc.modeOverride,
      allowedOrigins: draft.allowedOrigins ? [...draft.allowedOrigins] : undefined,
      allowedWebHosts: draft.allowedWebHosts ? [...draft.allowedWebHosts] : undefined,
      allowedMcpTools: draft.allowedMcpTools ? [...draft.allowedMcpTools] : undefined,
      allowedReadPaths: draft.allowedReadPaths ? [...draft.allowedReadPaths] : undefined,
      allowedWritePaths: draft.allowedWritePaths ? [...draft.allowedWritePaths] : undefined,
    }
  }

  if (conversation.parent === undefined) return null
  // Detach forks of task-owned subagents from the original root so they become independent
  // sessions with a snapshot of the root's policy at fork time.
  const draft = await tx.doc(ConversationPolicyDoc, conversation.id)
  if (draft.rootConversationId === undefined) return null
  const rootId = draft.rootConversationId
  delete draft.rootConversationId
  delete draft.presetBounds
  if (rootId !== Number(conversation.id) && rootId !== Number(conversation.parent.conversationId)) {
    const rootDoc = await tx.doc(ConversationPolicyDoc, conversationIdOf(rootId))
    if (rootDoc.modeOverride !== undefined) draft.modeOverride = rootDoc.modeOverride
    else delete draft.modeOverride
    const origins = unionLists(rootDoc.allowedOrigins, draft.allowedOrigins)
    const webHosts = unionLists(rootDoc.allowedWebHosts, draft.allowedWebHosts)
    const mcpTools = unionLists(rootDoc.allowedMcpTools, draft.allowedMcpTools)
    const readPaths = unionLists(rootDoc.allowedReadPaths, draft.allowedReadPaths)
    const writePaths = unionLists(rootDoc.allowedWritePaths, draft.allowedWritePaths)
    if (origins) draft.allowedOrigins = origins
    if (webHosts) draft.allowedWebHosts = webHosts
    if (mcpTools) draft.allowedMcpTools = mcpTools
    if (readPaths) draft.allowedReadPaths = readPaths
    if (writePaths) draft.allowedWritePaths = writePaths
  }
  return {
    modeOverride: draft.modeOverride,
    allowedOrigins: draft.allowedOrigins ? [...draft.allowedOrigins] : undefined,
    allowedWebHosts: draft.allowedWebHosts ? [...draft.allowedWebHosts] : undefined,
    allowedMcpTools: draft.allowedMcpTools ? [...draft.allowedMcpTools] : undefined,
    allowedReadPaths: draft.allowedReadPaths ? [...draft.allowedReadPaths] : undefined,
    allowedWritePaths: draft.allowedWritePaths ? [...draft.allowedWritePaths] : undefined,
  }
}

export async function readConversationPolicy(
  read: DocumentReader,
  conversationId: number,
  ctx: Context,
  resolveOwnerRootId?: (conversationId: number, ctx: Context) => Promise<number | undefined>
): Promise<ConversationPolicyState> {
  if (typeof read.snapshot !== 'function') return {}
  const convId = conversationIdOf(conversationId)
  const [snap, turn] = await Promise.all([
    read.snapshot(ConversationPolicyDoc, convId, ctx),
    read.snapshot(TurnPolicyDoc, convId, ctx),
  ])
  const base = snap ?? {}
  let merged: ConversationPolicyState = base
  const effectiveRootId =
    base.rootConversationId ??
    (resolveOwnerRootId ? await resolveOwnerRootId(conversationId, ctx) : undefined)
  if (effectiveRootId !== undefined && effectiveRootId !== conversationId) {
    const rootSnap = await read.snapshot(
      ConversationPolicyDoc,
      conversationIdOf(effectiveRootId),
      ctx
    )
    const bounds = base.presetBounds
    const isReadonly = bounds?.readonly === true
    // Only clamp an explicit 'yolo' override to 'scoped'; preserve `undefined` so a global
    // 'strict' default in permissionStore still applies to readonly subagents.
    const modeOverride: PermissionMode | undefined =
      isReadonly && rootSnap?.modeOverride === 'yolo' ? 'scoped' : rootSnap?.modeOverride
    merged = {
      ...base,
      rootConversationId: effectiveRootId,
      presetBounds: bounds,
      modeOverride,
      allowedOrigins:
        isReadonly || bounds?.denyBrowser
          ? undefined
          : unionLists(rootSnap?.allowedOrigins, base.allowedOrigins),
      allowedWebHosts: isReadonly
        ? undefined
        : unionLists(rootSnap?.allowedWebHosts, base.allowedWebHosts),
      allowedMcpTools:
        isReadonly || bounds?.denyMcp
          ? undefined
          : unionLists(rootSnap?.allowedMcpTools, base.allowedMcpTools),
      allowedReadPaths: isReadonly
        ? base.allowedReadPaths
        : unionLists(rootSnap?.allowedReadPaths, base.allowedReadPaths),
      allowedWritePaths: isReadonly
        ? undefined
        : unionLists(rootSnap?.allowedWritePaths, base.allowedWritePaths),
    }
  } else if (base.presetBounds?.readonly === true && base.modeOverride === 'yolo') {
    merged = { ...base, modeOverride: 'scoped' }
  }
  if (turn?.skipPreApplyReview) return { ...merged, skipPreApplyReview: true }
  return merged
}

export async function setConversationModeOverride(
  harness: Harness,
  conversationId: number,
  mode: PermissionMode | null,
  ctx: Context
): Promise<void> {
  await harness.commit(async (tx) => {
    const draft = await tx.doc(ConversationPolicyDoc, conversationIdOf(conversationId))
    if (mode === null) delete draft.modeOverride
    else draft.modeOverride = mode
  }, ctx)
}

export async function grantConversationPermission(
  harness: Harness,
  conversationId: number,
  grant: PolicyGrantMeta,
  ctx: Context
): Promise<void> {
  await harness.commit(async (tx) => {
    const draft = await tx.doc(ConversationPolicyDoc, conversationIdOf(conversationId))
    switch (grant.kind) {
      case 'origin':
        draft.allowedOrigins = appendUnique(draft.allowedOrigins, grant.origin)
        break
      case 'web_host':
        draft.allowedWebHosts = appendUnique(draft.allowedWebHosts, grant.host.toLowerCase())
        break
      case 'mcp_tool':
        draft.allowedMcpTools = appendUnique(draft.allowedMcpTools, grant.toolName)
        break
      case 'file_read':
        draft.allowedReadPaths = appendUnique(draft.allowedReadPaths, grant.path)
        break
      case 'file_write':
        draft.allowedWritePaths = appendUnique(draft.allowedWritePaths, grant.path)
        break
      default: {
        const exhaustive: never = grant
        return exhaustive
      }
    }
  }, ctx)
}

export async function setTurnSkipPreApply(
  harness: Harness,
  conversationId: number,
  skip: boolean,
  ctx: Context
): Promise<void> {
  await harness.commit(async (tx) => {
    const draft = await tx.doc(TurnPolicyDoc, conversationIdOf(conversationId))
    if (skip) draft.skipPreApplyReview = true
    else delete draft.skipPreApplyReview
  }, ctx)
}

export function grantMetaKey(grant: PolicyGrantMeta): string {
  switch (grant.kind) {
    case 'origin':
      return `origin:${grant.scope}:${grant.origin.toLowerCase()}`
    case 'web_host':
      return `web_host:local:${grant.host.toLowerCase()}`
    case 'mcp_tool':
      return `mcp_tool:${grant.scope}:${grant.toolName}`
    case 'file_read':
    case 'file_write': {
      const normalized =
        grant.scope === 'local' && CASE_INSENSITIVE_FS ? grant.path.toLowerCase() : grant.path
      return `${grant.kind}:${grant.scope}:${normalized}`
    }
    default: {
      const exhaustive: never = grant
      return exhaustive
    }
  }
}
