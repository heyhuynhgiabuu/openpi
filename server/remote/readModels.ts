/**
 * remote/readModels — read-only session models for the remote surface.
 *
 * The remote client is an untrusted renderer: it gets the same read models the
 * desktop renderer gets, through one authorization path. Session paths are
 * re-entered through authorizedSessionPath (allowlist of anchored roots or
 * authorized durable conversation ids), so a captured or guessed id outside the
 * active authorization is 404 — deny-only.
 */

import path from 'node:path'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type {
  AgentReviewSummary,
  SessionListItem,
  SessionTrajectoryResponse,
} from '../../src/lib/ipc'
import { getAgentReviewSummary } from '../services/agentReviewStore'
import { durableSessionPath, parseDurableSessionPath } from '../session/durablePath'
import { authorizedSessionPath, type SessionAuthDeps } from '../session/sessionAuth'
import type { SessionIndexStore } from '../session/sessionIndex'
import { buildSessionTrajectory } from '../session/sessionTrajectory'
import type { RemoteSessionView } from './protocol'

const DURABLE_SLUG_RE = /^durable-([1-9]\d*)$/

export interface RemoteReadModelDeps {
  auth: SessionAuthDeps
  sessionIndex: () => SessionIndexStore | null
  getDurableTrajectory?: (conversationId: number) => Promise<SessionTrajectoryResponse>
}

/** GET /api/session-list — the desktop's index, workspace-grouped by the client. */
export async function remoteSessionList(
  deps: RemoteReadModelDeps
): Promise<{ sessions: SessionListItem[] }> {
  const index = deps.sessionIndex()
  if (!index) return { sessions: [] }
  const sessions = await index.listSessions({}, undefined, undefined)
  return { sessions }
}

/**
 * Parse a durable session identifier from `durable://<id>` (already decoded once by `allowlist.ts`)
 * or the session-list slug `durable-<id>`. Returns null for non-durable or invalid ids.
 */
function parseRemoteDurableConversationId(sessionId: string): number | null {
  const direct = parseDurableSessionPath(sessionId)
  if (direct !== null) return direct

  const slug = DURABLE_SLUG_RE.exec(sessionId)
  if (slug?.[1]) {
    const parsed = Number(slug[1])
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }

  return null
}

/**
 * GET /api/session/:id — the trajectory of one session (durable or JSONL).
 * The id is an opaque token: authorization resolves it to an authorized durable
 * conversation or a session file under an anchored root, or the route answers 404
 * with no distinction between unknown and unauthorized.
 */
export async function remoteSessionView(
  deps: RemoteReadModelDeps,
  sessionId: string
): Promise<{ status: 200; body: RemoteSessionView } | { status: 404; body: { error: string } }> {
  const durableId = parseRemoteDurableConversationId(sessionId)
  if (durableId !== null) {
    if (!deps.getDurableTrajectory) return { status: 404, body: { error: 'not_found' } }
    const sessionPath = durableSessionPath(durableId)
    try {
      const authorized = authorizedSessionPath(deps.auth, sessionPath)
      const trajectory = await deps.getDurableTrajectory(durableId)
      return {
        status: 200,
        body: { sessionPath: authorized, trajectory },
      }
    } catch {
      return { status: 404, body: { error: 'not_found' } }
    }
  }

  const resolved = resolveSessionPath(deps, sessionId)
  if (!resolved) return { status: 404, body: { error: 'not_found' } }
  try {
    return {
      status: 200,
      body: {
        sessionPath: resolved,
        trajectory: buildSessionTrajectory(resolved),
      },
    }
  } catch {
    return { status: 404, body: { error: 'not_found' } }
  }
}

function resolveSessionPath(deps: RemoteReadModelDeps, id: string): string | null {
  // The id is a session-file stem: scan the anchored roots for `<id>.jsonl`
  // and authorize the hit. Nothing outside the roots can match, and the
  // allowlist's segment guard has already rejected separators and traversal,
  // so the id cannot smuggle a path.
  const agentDir = deps.auth.getAgentDir()
  const roots = [path.join(agentDir, 'sessions')]
  const workspace = deps.auth.activeWorkspacePath()
  if (workspace && !isRemoteWorkspaceKey(workspace))
    roots.push(path.join(workspace, '.pi', 'artifacts'))
  for (const root of roots) {
    try {
      return authorizedSessionPath(deps.auth, path.join(root, `${id}.jsonl`))
    } catch {
      continue
    }
  }
  return null
}

/** GET /api/turn-changes — the review snapshot summary, read-only. */
export function remoteTurnChanges(): AgentReviewSummary {
  return getAgentReviewSummary()
}
