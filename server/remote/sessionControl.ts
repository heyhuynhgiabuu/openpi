/**
 * remote/sessionControl — Phase 9.4 mobile prompt, steer, follow-up, and abort handlers.
 *
 * Security order is fail-closed:
 *   1. Separate desktop `controlEnabled` toggle must be ON (403 otherwise)
 *   2. Body must pass strict Zod validation (400 otherwise)
 *   3. An active desktop session must already exist (409 otherwise; remote cannot open workspaces)
 *   4. Dispatch through Electron main's `dispatchCommand` so desktop trust, policy, and pre-apply
 *      review gates apply identically, and emit a sanitized audit line without prompt text.
 */

import { randomUUID } from 'node:crypto'
import type { SidecarCommand } from '../pi/hostProtocol'
import {
  remoteAbortRequestSchema,
  remotePromptRequestSchema,
  type RemoteCapabilities,
} from './protocol'
import type { RemoteRequestContext } from './server'

export type RemotePromptMode = 'prompt' | 'steer' | 'follow_up'

export interface RemoteSessionControlDeps {
  isControlEnabled: () => boolean
  hasActiveSession: () => boolean
  isBrowserAvailable?: () => boolean
  /** Returns true when the command was delivered to the host runtime. */
  dispatchCommand: (command: SidecarCommand) => boolean
  onAudit?: (line: string) => void
}

export type RemoteControlResult = { status: number; body: unknown } | { ok: true }

export function readRemoteCapabilities(
  deps: RemoteSessionControlDeps | undefined
): RemoteCapabilities {
  const base: RemoteCapabilities = {
    controlEnabled: Boolean(deps?.isControlEnabled()),
    hasActiveSession: Boolean(deps?.hasActiveSession()),
  }
  if (deps?.isBrowserAvailable !== undefined) {
    base.browserAvailable = deps.isBrowserAvailable()
  }
  return base
}

export function handleRemotePromptAction(
  mode: RemotePromptMode,
  deps: RemoteSessionControlDeps | undefined,
  context: RemoteRequestContext
): RemoteControlResult {
  if (context.role === 'viewer') return { status: 403, body: { error: 'insufficient_role' } }
  if (!deps || !deps.isControlEnabled()) {
    return { status: 403, body: { error: 'remote_control_disabled' } }
  }
  const decoded = remotePromptRequestSchema.safeParse(context.body)
  if (!decoded.success) {
    return { status: 400, body: { error: 'invalid_request' } }
  }
  if (!deps.hasActiveSession()) {
    return { status: 409, body: { error: 'no_active_session' } }
  }
  const requestId = decoded.data.requestId
    ? `remote:${context.deviceId}:${decoded.data.requestId}`
    : `remote:${context.deviceId}:${mode}:${randomUUID()}`
  if (!deps.dispatchCommand({ type: mode, text: decoded.data.text, requestId })) {
    return { status: 503, body: { error: 'sidecar_unavailable' } }
  }
  deps.onAudit?.(`[openpi:remote] ${mode} from device #${context.deviceId}`)
  return { ok: true }
}

export function handleRemoteAbort(
  deps: RemoteSessionControlDeps | undefined,
  context: RemoteRequestContext
): RemoteControlResult {
  if (context.role === 'viewer') return { status: 403, body: { error: 'insufficient_role' } }
  if (!deps || !deps.isControlEnabled()) {
    return { status: 403, body: { error: 'remote_control_disabled' } }
  }
  const decoded = remoteAbortRequestSchema.safeParse(context.body ?? {})
  if (!decoded.success) {
    return { status: 400, body: { error: 'invalid_request' } }
  }
  if (!deps.hasActiveSession()) {
    return { status: 409, body: { error: 'no_active_session' } }
  }
  if (!deps.dispatchCommand({ type: 'abort' })) {
    return { status: 503, body: { error: 'sidecar_unavailable' } }
  }
  deps.onAudit?.(`[openpi:remote] abort from device #${context.deviceId}`)
  return { ok: true }
}
