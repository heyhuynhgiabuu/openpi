/**
 * sessionReplace.ts — replace the active session in place (fork, reload) with
 * rollback. Main's state is suspended (null) for the duration of the request;
 * if anything else applied a session meanwhile (the user opened another one),
 * this replacement's late result or failure must not overwrite it. A newer
 * in-place replacement also suspends (state null again), so each one takes a
 * generation and a superseded one stands down even if state is null.
 */
import { type SessionReady, sessionReadySchema } from '../../src/lib/ipc'
import type { SessionReadyPayload } from '../pi/hostProtocol'
import type { SessionState } from './sessionHost'

export interface SessionReplaceDeps {
  getSessionState: () => SessionState | null
  normalizeSessionReady: (payload: SessionReady) => SessionReady
  applySessionValues: (ready: SessionReady) => void
  suspendSessionValues: () => void
  restoreSessionValues: (state: SessionState) => void
  refreshSessionIndex: () => Promise<void>
}

let generation = 0

export async function replaceActiveSession(
  deps: SessionReplaceDeps,
  current: SessionState,
  request: () => Promise<SessionReadyPayload>
): Promise<void> {
  const mine = ++generation
  deps.suspendSessionValues()
  // Another session took over while this request was pending: it wins.
  const superseded = () => mine !== generation || deps.getSessionState() !== null
  let ready: SessionReady
  try {
    ready = deps.normalizeSessionReady(sessionReadySchema.parse(await request()))
  } catch (error) {
    if (!superseded()) deps.restoreSessionValues(current)
    throw error
  }
  if (superseded()) return
  deps.applySessionValues(ready)
  await deps.refreshSessionIndex()
}
