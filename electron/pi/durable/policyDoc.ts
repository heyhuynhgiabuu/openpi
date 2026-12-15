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

const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32'

/**
 * Durable per-conversation permission overrides and session-scoped grants.
 * Uses `type` (not `interface`) because `defineDoc<T extends JsonObject>` requires
 * index-signature compatibility with `JsonObject`.
 */
export type ConversationPolicyState = {
  modeOverride?: PermissionMode
  allowedOrigins?: string[]
  allowedMcpTools?: string[]
  allowedReadPaths?: string[]
  allowedWritePaths?: string[]
  skipPreApplyReview?: boolean
}

export type TurnPolicyState = {
  skipPreApplyReview?: boolean
}

export type PolicyGrantMeta =
  | { kind: 'origin'; origin: string; scope: PermissionScope }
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

/**
 * Inherit parent conversation's policy override and grants onto task-owned subagents.
 * Forks already inherit `ConversationPolicyDoc` automatically via `fork: 'current'`.
 */
export async function inheritConversationPolicyOnCreate(
  tx: Tx,
  conversation: ConversationRecord
): Promise<ConversationPolicyState | null> {
  const parentId = conversation.owner?.conversationId
  if (parentId === undefined) return null
  const parentDoc = await tx.doc(ConversationPolicyDoc, parentId)
  const hasState =
    parentDoc.modeOverride !== undefined ||
    (parentDoc.allowedOrigins?.length ?? 0) > 0 ||
    (parentDoc.allowedMcpTools?.length ?? 0) > 0 ||
    (parentDoc.allowedReadPaths?.length ?? 0) > 0 ||
    (parentDoc.allowedWritePaths?.length ?? 0) > 0
  if (!hasState) return null

  const draft = await tx.doc(ConversationPolicyDoc, conversation.id)
  if (parentDoc.modeOverride !== undefined) draft.modeOverride = parentDoc.modeOverride
  if (parentDoc.allowedOrigins?.length) draft.allowedOrigins = [...parentDoc.allowedOrigins]
  if (parentDoc.allowedMcpTools?.length) draft.allowedMcpTools = [...parentDoc.allowedMcpTools]
  if (parentDoc.allowedReadPaths?.length) draft.allowedReadPaths = [...parentDoc.allowedReadPaths]
  if (parentDoc.allowedWritePaths?.length)
    draft.allowedWritePaths = [...parentDoc.allowedWritePaths]
  return {
    modeOverride: draft.modeOverride,
    allowedOrigins: draft.allowedOrigins ? [...draft.allowedOrigins] : undefined,
    allowedMcpTools: draft.allowedMcpTools ? [...draft.allowedMcpTools] : undefined,
    allowedReadPaths: draft.allowedReadPaths ? [...draft.allowedReadPaths] : undefined,
    allowedWritePaths: draft.allowedWritePaths ? [...draft.allowedWritePaths] : undefined,
  }
}

export async function readConversationPolicy(
  read: DocumentReader,
  conversationId: number,
  ctx: Context
): Promise<ConversationPolicyState> {
  if (typeof read.snapshot !== 'function') return {}
  const convId = conversationIdOf(conversationId)
  const [snap, turn] = await Promise.all([
    read.snapshot(ConversationPolicyDoc, convId, ctx),
    read.snapshot(TurnPolicyDoc, convId, ctx),
  ])
  const base = snap ?? {}
  if (turn?.skipPreApplyReview) return { ...base, skipPreApplyReview: true }
  return base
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
