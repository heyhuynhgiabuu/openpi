import type { BrowserWindow } from 'electron'
import { IPC, type OutputLine, type SessionReady } from '../../src/lib/ipc'
import { readPolicyPreferences } from '../../src/lib/policyPreferences'
import { removeWorktree } from '../git/worktree'
import type { SidecarMessage } from '../pi/sidecar'
import { PiSidecarHost } from '../pi/sidecarHost'
import { sidecarPolicyEnv } from '../pi/sidecarPolicyEnv'
import { RUNTIME_PREF_KEY, resolveRuntime } from '../pi/runtimePreference'
import { emitSessionError } from '../services/notificationHost'
import type { DurableMainHost } from './durableMainHost'
import type { SessionIndexStore } from './sessionIndex'
import { threadCwdRegistry } from './threadCwd'
// ─── Types ─────────────────────────────────────────────────────────────────────

export type SessionState = {
  cwd: string
  sessionFile: string | null
  sessionId: string | null
  runtime?: 'sdk' | 'durable'
}

export type StartSessionOptions = {
  sessionFile?: string
  /** Entry ID to fork from. When set, opens the session positioned at this entry. */
  forkEntryId?: string
  /** Git worktree path (when session is in worktree mode). */
  worktreePath?: string
  /** Original repository root (when worktreePath is set, root is the repo, not worktree). */
  rootCwd?: string
}

// ─── Module state ──────────────────────────────────────────────────────────────

let _state: SessionState | null = null
let _deferredWorkspace: string | null = null
let _refreshInFlight: Promise<void> | null = null
let _piSidecarHost: PiSidecarHost | null = null
let _replacementGeneration = 0

// ─── External references (set by main.ts) ──────────────────────────────────────
let _mainWindow: BrowserWindow | null = null
let _sessionIndex: SessionIndexStore | null = null
let _durableMainHost: DurableMainHost | null = null
export const setSessionHostMainWindow = (win: BrowserWindow | null): void => {
  _mainWindow = win
}
export const setSessionHostSessionIndex = (si: SessionIndexStore | null): void => {
  _sessionIndex = si
}
export const setSessionHostDurableHost = (host: DurableMainHost | null): void => {
  _durableMainHost = host
}
export const getDurableMainHost = (): DurableMainHost | null => _durableMainHost
export const isSdkRuntimeSelected = (): boolean =>
  resolveRuntime(_sessionIndex?.getPref(RUNTIME_PREF_KEY)) === 'sdk'
function sendToMainWindow(channel: string, ...args: unknown[]): void {
  if (!_mainWindow || _mainWindow.isDestroyed()) return
  _mainWindow.webContents.send(channel, ...args)
}
// ─── Callbacks (bridge to main.ts lazy imports) ────────────────────────────────
let _onOutputLine: ((line: OutputLine) => void) | null = null
let _onRestartGitMonitoring: ((cwd: string) => void) | null = null
let _onStopGitMonitoring: (() => void) | null = null
let _onMaybeCheckPiUpdate: (() => void) | null = null
let _onSidecarMessage: ((msg: SidecarMessage) => void) | null = null
let _onSessionStateChanged: (() => void) | null = null
export const setOnOutputLine = (fn: (line: OutputLine) => void): void => {
  _onOutputLine = fn
}
export const setOnRestartGitMonitoring = (fn: (cwd: string) => void): void => {
  _onRestartGitMonitoring = fn
}
export const setOnStopGitMonitoring = (fn: () => void): void => {
  _onStopGitMonitoring = fn
}
export const setOnMaybeCheckPiUpdate = (fn: () => void): void => {
  _onMaybeCheckPiUpdate = fn
}
export const setOnSidecarMessage = (fn: (msg: SidecarMessage) => void): void => {
  _onSidecarMessage = fn
}
export const setOnSessionStateChanged = (fn: () => void): void => {
  _onSessionStateChanged = fn
}
export const getSessionState = (): SessionState | null => _state
export const getDeferredWorkspace = (): string | null => _deferredWorkspace
export const getPiSidecarHost = (): PiSidecarHost | null => _piSidecarHost
export const createRequestId = (): string =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
export const requirePiSidecar = (): PiSidecarHost => ensurePiSidecarStarted()

export function ensurePiSidecarStarted(): PiSidecarHost {
  if (!_piSidecarHost) {
    _piSidecarHost = new PiSidecarHost({
      onMessage: (msg) => _onSidecarMessage?.(msg),
      onCrash: () => emitSessionError('Pi sidecar crashed repeatedly.', 'pi_sidecar_crashed'),
      getPolicyEnv: () =>
        sidecarPolicyEnv(readPolicyPreferences((key) => _sessionIndex?.getPref(key) ?? null)),
    })
    _piSidecarHost.start()
  }
  return _piSidecarHost
}

// ─── State mutation helpers (called from main.ts handleSidecarMessage) ─────────

export function applySessionValues(ready: SessionReady): void {
  _state = {
    cwd: ready.cwd,
    sessionFile: ready.sessionFile,
    sessionId: ready.sessionId,
    runtime: ready.runtime,
  }
  _deferredWorkspace = null
  if (ready.sessionId) {
    threadCwdRegistry.register(ready.sessionId, { root: ready.cwd })
    threadCwdRegistry.setActive(ready.sessionId)
  }
  sendToMainWindow(IPC.SESSION_READY, ready)
  _onRestartGitMonitoring?.(ready.cwd)
}

export function suspendSessionValues(): void {
  if (_state?.sessionId) threadCwdRegistry.unregister(_state.sessionId)
  _state = null
  _deferredWorkspace = null
  threadCwdRegistry.clearActive()
  _onStopGitMonitoring?.()
}

export function restoreSessionValues(state: SessionState): void {
  _state = state
  if (state.sessionId) {
    threadCwdRegistry.register(state.sessionId, { root: state.cwd })
    threadCwdRegistry.setActive(state.sessionId)
  }
  _onRestartGitMonitoring?.(state.cwd)
  _onSessionStateChanged?.()
}

export function clearSessionState(): void {
  if (_state?.sessionId) {
    const cwd = threadCwdRegistry.get(_state.sessionId)
    if (cwd?.worktreePath) {
      removeWorktree(cwd.root, cwd.worktreePath).catch(() => undefined)
    }
    threadCwdRegistry.unregister(_state.sessionId)
  }
  _state = null
  _deferredWorkspace = null
  threadCwdRegistry.clearActive()
  _onSessionStateChanged?.()
}

export function applySessionReady(ready: SessionReady, _cwd: string): void {
  applySessionValues(ready)
}

export function resolveActiveCwd(): string {
  return _state?.cwd ?? _deferredWorkspace ?? ''
}

// ─── Session lifecycle ─────────────────────────────────────────────────────────

export function normalizeSessionReady(payload: SessionReady): SessionReady {
  return {
    ...payload,
    sessionName: payload.sessionFile
      ? (_sessionIndex?.getSessionTitle(payload.sessionFile) ?? payload.sessionName ?? null)
      : (payload.sessionName ?? null),
  }
}

export async function startSession(cwd: string, options: StartSessionOptions = {}): Promise<void> {
  const generation = ++_replacementGeneration
  const previous = _state
  _deferredWorkspace = null

  // Clear the privileged active cwd synchronously before any await so concurrent IPC handlers
  // cannot act on the previous workspace while replacement is in flight.
  suspendSessionValues()

  const requestId = createRequestId()
  let readyPayload: SessionReady
  try {
    const workspacePath = _sessionIndex ? await _sessionIndex.upsertWorkspace(cwd) : cwd
    if (!isSdkRuntimeSelected() && _durableMainHost) {
      readyPayload = await _durableMainHost.startSession(workspacePath, {
        sessionFile: options.sessionFile,
      })
    } else {
      const response = await ensurePiSidecarStarted().request<
        Extract<SidecarMessage, { type: 'session_ready' }>
      >({
        type: 'start_session',
        requestId,
        cwd: workspacePath,
        workspaceTrusted: _sessionIndex?.isWorkspaceTrusted(workspacePath) ?? false,
        runtimePreference: _sessionIndex?.getPref(RUNTIME_PREF_KEY) ?? undefined,
        sessionFile: options.sessionFile,
        forkEntryId: options.forkEntryId,
      })
      readyPayload = response.payload as SessionReady
      await _durableMainHost?.detachForeground()
    }
  } catch (error) {
    if (generation === _replacementGeneration && previous) restoreSessionValues(previous)
    throw error
  }

  if (generation !== _replacementGeneration) return
  const ready = normalizeSessionReady(readyPayload)
  applySessionValues(ready)

  // Worktree mode: correct registry entry to reflect root repo + worktree path.
  if (options.worktreePath && options.rootCwd && ready.sessionId) {
    threadCwdRegistry.update(ready.sessionId, {
      root: options.rootCwd,
      worktreePath: options.worktreePath,
    })
  }

  _onMaybeCheckPiUpdate?.()
  try {
    await refreshSessionIndex()
  } catch (error) {
    if (generation === _replacementGeneration && previous) restoreSessionValues(previous)
    throw error
  }
}

export async function ensureActiveSession(): Promise<SessionState | null> {
  if (_state) return _state
  if (!_deferredWorkspace) return null
  await startSession(_deferredWorkspace)
  return _state
}

export function activeWorkspacePath(): string | null {
  return _state?.cwd ?? _deferredWorkspace ?? null
}

export async function showDeferredWorkspace(cwd: string): Promise<void> {
  const generation = _replacementGeneration
  const workspacePath = (await _sessionIndex?.upsertWorkspace(cwd)) ?? cwd
  if (generation !== _replacementGeneration || _state !== null) return
  _deferredWorkspace = workspacePath
  const ready: SessionReady = {
    cwd: workspacePath,
    sessionFile: null,
    sessionId: null,
    sessionName: null,
    model: null,
    thinkingLevel: null,
  }
  sendToMainWindow(IPC.SESSION_READY, ready)
  void refreshSessionIndex()
  _onMaybeCheckPiUpdate?.()
}

export async function refreshSessionIndex(): Promise<void> {
  if (!_sessionIndex) return
  if (_refreshInFlight) return _refreshInFlight

  _refreshInFlight = (async () => {
    try {
      const workspacePath = activeWorkspacePath()
      if (!workspacePath) {
        sendToMainWindow(IPC.SESSION_INDEX_UPDATED)
        return
      }
      await _sessionIndex?.refreshSessions(_state?.sessionFile ?? null, workspacePath)
      sendToMainWindow(IPC.SESSION_INDEX_UPDATED)
    } catch (err) {
      emitSessionError(
        err instanceof Error ? err.message : String(err),
        'session_index_refresh_failed'
      )
    } finally {
      _refreshInFlight = null
    }
  })()

  return _refreshInFlight
}
