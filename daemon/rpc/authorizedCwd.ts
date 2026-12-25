import fs from 'node:fs'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { isLinkedWorktreeOf } from '../../server/git/worktree'
import { canonicalizePath } from '../../server/session/sessionEntryUtils'
import type { SessionIndexStore } from '../../server/session/sessionIndex'
import { listLiveSessionWorktrees } from '../../server/session/worktreeStore'
import { validateLocalWorkspacePath } from '../workspaceGuard'
import { RpcError } from './types'

export interface AuthorizedCwdDeps {
  readonly dataDir: string
  readonly sessionIndex: SessionIndexStore
  readonly db?: SqliteDatabase
}

export interface AuthorizedCwd {
  readonly cwd: string
  readonly rootCwd: string
  readonly trusted: boolean
}

/**
 * Authorizes a local workspace or a live managed session worktree (joined with
 * `sessions.deleted_at is null` and verified via `isWorktree` + registered `rootCwd`).
 * Never widens `sessions.create` / `workspaces.setTrust`.
 */
export async function resolveAuthorizedCwd(
  deps: AuthorizedCwdDeps,
  rawCwd: string
): Promise<AuthorizedCwd> {
  let canonical: string
  try {
    canonical = validateLocalWorkspacePath(rawCwd, deps.dataDir)
  } catch {
    throw new RpcError(403, 'workspace_not_allowed', 'Workspace is not allowed')
  }
  const registered = await deps.sessionIndex.listWorkspaces()
  const registeredSet = new Set(registered.map((ws) => ws.path))
  if (registeredSet.has(canonical)) {
    return {
      cwd: canonical,
      rootCwd: canonical,
      trusted: deps.sessionIndex.isWorkspaceTrusted(canonical),
    }
  }
  if (deps.db) {
    for (const wt of await listLiveSessionWorktrees(deps.db)) {
      if (!registeredSet.has(wt.rootCwd)) continue
      try {
        const st = fs.lstatSync(wt.worktreePath)
        if (st.isSymbolicLink() || !st.isDirectory()) continue
      } catch {
        continue
      }
      let wtCanonical: string
      try {
        wtCanonical = validateLocalWorkspacePath(wt.worktreePath, deps.dataDir)
      } catch {
        continue
      }
      if (!isLinkedWorktreeOf(wtCanonical, canonicalizePath(wt.rootCwd))) continue
      if (wtCanonical === canonical) {
        return {
          cwd: canonical,
          rootCwd: wt.rootCwd,
          trusted: deps.sessionIndex.isWorkspaceTrusted(canonical),
        }
      }
    }
  }
  throw new RpcError(403, 'workspace_not_allowed', 'Workspace is not authorized')
}

export async function resolveAuthorizedCwdOrNull(
  deps: AuthorizedCwdDeps,
  rawCwd: string
): Promise<string | null> {
  try {
    return (await resolveAuthorizedCwd(deps, rawCwd)).cwd
  } catch {
    return null
  }
}
