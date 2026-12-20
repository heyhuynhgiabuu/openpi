/**
 * remote/handlers — the P0 remote handlers bound to desktop read models.
 *
 * Every handler here is read-only except the two gate endpoints, and the gate
 * endpoints carry no decision logic of their own: they decode the body, clamp
 * approvedIndexes against the gate's hunk payload (the same rule the desktop
 * parseReviewAnswer applies: out-of-range or non-integer entries become an
 * empty approval, never a partial one), and hand the decision to the registry.
 * First resolver — desktop or remote — wins; the loser gets 409/410.
 */

import type { SessionTrajectoryResponse } from '../../src/lib/ipc'
import type { SessionAuthDeps } from '../session/sessionAuth'
import type { SessionIndexStore } from '../session/sessionIndex'
import { parseRemoteAskQuestionPayload, validateRemoteAskQuestionAnswers } from './askQuestionGate'
import type { GateRegistry, GateSnapshot } from './gates'
import { gateDecisionSchema } from './protocol'
import { remoteSessionList, remoteSessionView, remoteTurnChanges } from './readModels'
import {
  handleRemoteAbort,
  handleRemotePromptAction,
  readRemoteCapabilities,
  type RemoteSessionControlDeps,
} from './sessionControl'
import type { RemoteHandlers, RemoteRequestContext } from './server'

export interface RemoteHandlersDeps {
  auth: SessionAuthDeps
  sessionIndex: () => SessionIndexStore | null
  getDurableTrajectory?: (conversationId: number) => Promise<SessionTrajectoryResponse>
  registry: GateRegistry
  control?: RemoteSessionControlDeps
}

/** Handler results may carry an explicit status (404/400); plain values are 200. */
export type RemoteHandlerResult = { status: number; body: unknown } | object

export function createRemoteHandlers(deps: RemoteHandlersDeps): RemoteHandlers {
  const readDeps = {
    auth: deps.auth,
    sessionIndex: deps.sessionIndex,
    getDurableTrajectory: deps.getDurableTrajectory,
  }
  return {
    capabilities: async () => readRemoteCapabilities(deps.control),
    'session-list': async () => remoteSessionList(readDeps),
    session: async (context) => remoteSessionView(readDeps, context.params.id ?? ''),
    'session-prompt': async (context) => handleRemotePromptAction('prompt', deps.control, context),
    'session-steer': async (context) => handleRemotePromptAction('steer', deps.control, context),
    'session-follow-up': async (context) =>
      handleRemotePromptAction('follow_up', deps.control, context),
    'session-abort': async (context) => handleRemoteAbort(deps.control, context),
    'turn-changes': async () => remoteTurnChanges(),
    gates: async () => ({ gates: deps.registry.pendingWithTokens() }),
    'gate-approve': async (context) => decideGate(deps.registry, deps.control, context, true),
    'gate-deny': async (context) => decideGate(deps.registry, deps.control, context, false),
  }
}

async function decideGate(
  registry: GateRegistry,
  control: RemoteSessionControlDeps | undefined,
  context: RemoteRequestContext,
  approved: boolean
): Promise<RemoteHandlerResult> {
  const decoded = gateDecisionSchema.safeParse(context.body)
  if (!decoded.success) return { status: 400, body: { error: 'invalid_request' } }

  const id = context.params.id ?? ''
  const auditBox: { info: { answersCount: number; hasOther: boolean } | null } = { info: null }
  const result = registry.resolveRemotely(id, decoded.data.gateToken, { approved }, (snapshot) => {
    const askPayload =
      snapshot.kind === 'input' ? parseRemoteAskQuestionPayload(snapshot.payload) : null
    if (askPayload) {
      if (decoded.data.approvedIndexes !== undefined) {
        return { ok: false, status: 400, error: 'invalid_request' }
      }
      if (!approved) {
        if (decoded.data.answers !== undefined) {
          return { ok: false, status: 400, error: 'invalid_request' }
        }
        auditBox.info = { answersCount: 0, hasOther: false }
        return { ok: true }
      }
      const checked = validateRemoteAskQuestionAnswers(
        askPayload.questions,
        decoded.data.answers,
        Boolean(control?.isControlEnabled())
      )
      if (!checked.ok) return checked
      auditBox.info = { answersCount: checked.payload.answers.length, hasOther: checked.hasOther }
      return { ok: true, askAnswers: checked.payload }
    }
    if (decoded.data.answers !== undefined) {
      return { ok: false, status: 400, error: 'invalid_request' }
    }
    return {
      ok: true,
      approvedIndexes: clampApprovedIndexes(snapshot, decoded.data.approvedIndexes),
    }
  })

  if (result.ok) {
    if (auditBox.info) {
      const action = approved ? 'answered' : 'dismissed'
      control?.onAudit?.(
        `[openpi:remote] ask_question ${action} from device #${context.deviceId} (answers=${auditBox.info.answersCount}, hasOther=${auditBox.info.hasOther})`
      )
    }
    return { ok: true }
  }
  if (result.reason === 'rejected') {
    return { status: result.status, body: { error: result.error } }
  }
  // The design's status contract: a settled gate is a conflict (409); an
  // unknown id, a wrong token, or an expired gate are all gone (410).
  if (result.reason === 'already_resolved') {
    return { status: 409, body: { error: 'already_resolved' } }
  }
  return { status: 410, body: { error: result.reason } }
}

/**
 * Mirrors the desktop parseReviewAnswer: only integer indexes inside the
 * gate's hunk payload survive, deduplicated and sorted. Gates without a hunk
 * payload (confirm/input) accept no indexes at all.
 */
function clampApprovedIndexes(
  snapshot: GateSnapshot | undefined,
  approvedIndexes: number[] | undefined
): number[] | undefined {
  if (approvedIndexes === undefined) return undefined
  const hunks = (snapshot?.payload as { hunks?: unknown } | undefined)?.hunks
  const count = Array.isArray(hunks) ? hunks.length : 0
  const inRange = new Set<number>()
  for (const value of approvedIndexes) {
    if (Number.isInteger(value) && value >= 0 && value < count) inRange.add(value)
  }
  return [...inRange].sort((a, b) => a - b)
}
