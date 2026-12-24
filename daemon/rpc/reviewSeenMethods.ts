import { z } from 'zod'
import {
  REVIEW_SEEN_MAX_PATHS_PER_BUCKET,
  type ReviewSeenBucketSnapshot,
  type ReviewSeenStore,
} from '../../server/services/reviewSeenStore'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { resolveAuthorizedCwd, type AuthorizedCwdDeps } from './authorizedCwd'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

export interface ReviewSeenRpcDeps extends AuthorizedCwdDeps {
  readonly reviewSeenStore: ReviewSeenStore
  readonly onReviewSeenChanged?: (snapshot: ReviewSeenBucketSnapshot) => void
}

const REVIEW_SEEN_MARK_MAX_BODY_BYTES = 2 * 1024 * 1024

const sourceSchema = z.enum(['git', 'last-turn'])
const entrySchema = z
  .object({
    path: z.string().min(1).max(2048),
    baseSig: z.string().max(512),
    diffHash: z.string().max(128).nullable(),
  })
  .strict()

const listSchema = z.object({ cwd: z.string().min(1), source: sourceSchema.optional() }).strict()
const markSchema = z
  .object({
    cwd: z.string().min(1),
    source: sourceSchema,
    entries: z.array(entrySchema).min(1).max(REVIEW_SEEN_MAX_PATHS_PER_BUCKET),
  })
  .strict()
const unmarkSchema = z
  .object({
    cwd: z.string().min(1),
    source: sourceSchema,
    path: z.string().min(1).max(2048),
  })
  .strict()

async function resolveReviewSeenCwd(deps: ReviewSeenRpcDeps, rawCwd: string): Promise<string> {
  if (isRemoteWorkspaceKey(rawCwd)) {
    const workspaces = await deps.sessionIndex.listWorkspaces()
    if (!workspaces.some((ws) => ws.path === rawCwd)) {
      throw new RpcError(403, 'workspace_not_allowed', 'Workspace is not registered')
    }
    return rawCwd
  }
  return (await resolveAuthorizedCwd(deps, rawCwd)).cwd
}

export function buildReviewSeenRpcMethods(
  deps: ReviewSeenRpcDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const read = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'read', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })
  const mutate = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'mutate', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })

  return [
    [
      'reviewSeen.list',
      read(listSchema, async ({ cwd: rawCwd, source }) => {
        const cwd = await resolveReviewSeenCwd(deps, rawCwd)
        return deps.reviewSeenStore.list(cwd, source)
      }),
    ],
    [
      'reviewSeen.mark',
      defineRpcMethod({
        access: 'mutate',
        maxBodyBytes: REVIEW_SEEN_MARK_MAX_BODY_BYTES,
        schema: markSchema,
        handler: async ({ cwd: rawCwd, source, entries }) => {
          const cwd = await resolveReviewSeenCwd(deps, rawCwd)
          const { snapshot, evicted } = await deps.reviewSeenStore.markWithEvictions(
            cwd,
            source,
            entries
          )
          for (const empty of evicted) deps.onReviewSeenChanged?.(empty)
          deps.onReviewSeenChanged?.(snapshot)
          return snapshot
        },
      }),
    ],
    [
      'reviewSeen.unmark',
      mutate(unmarkSchema, async ({ cwd: rawCwd, source, path }) => {
        const cwd = await resolveReviewSeenCwd(deps, rawCwd)
        const snapshot = await deps.reviewSeenStore.unmark(cwd, source, path)
        deps.onReviewSeenChanged?.(snapshot)
        return snapshot
      }),
    ],
    [
      'reviewSeen.clear',
      mutate(listSchema, async ({ cwd: rawCwd, source }) => {
        const cwd = await resolveReviewSeenCwd(deps, rawCwd)
        const cleared = await deps.reviewSeenStore.clear(cwd, source)
        for (const snapshot of cleared) deps.onReviewSeenChanged?.(snapshot)
        return { ok: true }
      }),
    ],
  ]
}
