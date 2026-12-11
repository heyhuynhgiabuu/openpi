/**
 * sessionReplace.ts — replace the active session in place (fork, reload) with
 * rollback. Main's state is suspended (null) for the duration of the request;
 * if anything else applied a session meanwhile (the user opened another one),
 * this replacement's late result or failure must not overwrite it.
 */
import type { SessionReady } from '../../src/lib/ipc'
import type { SessionState } from './sessionHost'

export interface SessionReplaceDeps {
  getSessionState: () => SessionState | null
  normalizeSessionReady: (payload: SessionReady) => SessionReady
  applySessionValues: (ready: SessionReady) => void
  suspendSessionValues: () => void
  restoreSessionValues: (state: SessionState) => void
  refreshSessionIndex: () => Promise<void>
}

export async function replaceActiveSession(
  deps: SessionReplaceDeps,
  current: SessionState,
  request: () => Promise<SessionReady>
): Promise<void> {
  deps.suspendSessionValues()
  let ready: SessionReady
  try {
    ready = deps.normalizeSessionReady(await request())
  } catch (error) {
    if (deps.getSessionState() === null) deps.restoreSessionValues(current)
    throw error
  }
  // Another session took over while this request was pending: it wins.
  if (deps.getSessionState() !== null) return
  deps.applySessionValues(ready)
  await deps.refreshSessionIndex()
}
