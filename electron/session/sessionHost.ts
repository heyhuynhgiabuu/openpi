import { IPC, type SessionReady } from '../../src/lib/ipc'
import { emitChanged } from '../services/agentReviewStore'
import { emitSessionError } from '../services/notificationHost'
import { setActiveWorkbenchSession } from '../services/workbenchContext'
import type { DurableMainHost } from './durableMainHost'
import type { SessionIndexStore } from './sessionIndex'
import { trackSessionStart } from './sessionStart'
import { sendSessionReady, sendToMainWindow } from './sessionWindow'
import { threadCwdRegistry } from './threadCwd'
import { upsertSessionWorktree } from './worktreeStore'

export type SessionState = {
  cwd: string
  sessionFile: string | null
  sessionId: string | null
  runtime?: 'sdk' | 'durable'
  rootCwd?: string | null
  worktreeBranch?: string | null
}

export type StartSessionOptions = {
  sessionFile?: string
  forkEntryId?: string
  worktreePath?: string
  rootCwd?: string
  branchName?: string
}

let _state: SessionState | null = null
let _deferredWorkspace: string | null = null
let _pendingModel: { provider: string; modelId: string } | null = null
let _pendingThinkingLevel: string | null = null
let _refreshInFlight: Promise<void> | null = null
let _replacementGeneration = 0

export const getPendingModel = () => _pendingModel
export const setPendingModel = (m: { provider: string; modelId: string } | null) => {
  _pendingModel = m
}
export const getPendingThinkingLevel = () => _pendingThinkingLevel
export const setPendingThinkingLevel = (l: string | null) => {
  _pendingThinkingLevel = l
}

let _sessionIndex: SessionIndexStore | null = null
let _durableMainHost: DurableMainHost | null = null
const _worktreeMetaByCwd = new Map<string, { rootCwd: string; worktreeBranch: string | null }>()

export const setSessionHostSessionIndex = (si: SessionIndexStore | null): void => {
  _sessionIndex = si
}
export const setSessionHostDurableHost = (host: DurableMainHost | null): void => {
  _durableMainHost = host
}
export const getDurableMainHost = (): DurableMainHost | null => _durableMainHost

let _onRestartGitMonitoring: ((cwd: string) => void) | null = null
let _onStopGitMonitoring: (() => void) | null = null
let _onMaybeCheckPiUpdate: (() => void) | null = null
let _onSessionStateChanged: (() => void) | null = null

export const setOnRestartGitMonitoring = (fn: (cwd: string) => void): void => {
  _onRestartGitMonitoring = fn
}
export const setOnStopGitMonitoring = (fn: () => void): void => {
  _onStopGitMonitoring = fn
}
export const setOnMaybeCheckPiUpdate = (fn: () => void): void => {
  _onMaybeCheckPiUpdate = fn
}
export const setOnSessionStateChanged = (fn: () => void): void => {
  _onSessionStateChanged = fn
}

export const getSessionState = (): SessionState | null => _state
export const getDeferredWorkspace = (): string | null => _deferredWorkspace
export const createRequestId = (): string =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

export function applySessionValues(ready: SessionReady): void {
  _state = {
    cwd: ready.cwd,
    sessionFile: ready.sessionFile,
    sessionId: ready.sessionId,
    runtime: ready.runtime ?? 'durable',
    rootCwd: ready.rootCwd ?? null,
    worktreeBranch: ready.worktreeBranch ?? null,
  }
  _deferredWorkspace = null
  if (ready.sessionId) {
    const cwdEntry: { root: string; worktreePath?: string } = { root: ready.rootCwd ?? ready.cwd }
    if (ready.rootCwd && ready.rootCwd !== ready.cwd) cwdEntry.worktreePath = ready.cwd
    threadCwdRegistry.register(ready.sessionId, cwdEntry)
    threadCwdRegistry.setActive(ready.sessionId)
  }
  sendSessionReady(ready)
  setActiveWorkbenchSession(ready.sessionFile ?? ready.sessionId ?? ready.cwd)
  emitChanged(ready.cwd, ready.sessionFile)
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
  if (_state?.sessionId) threadCwdRegistry.unregister(_state.sessionId)
  _state = null
  _deferredWorkspace = null
  threadCwdRegistry.clearActive()
  _onSessionStateChanged?.()
}

export const applySessionReady: (ready: SessionReady, cwd: string) => void = applySessionValues
export const resolveActiveCwd = (): string => _state?.cwd ?? _deferredWorkspace ?? ''

export function normalizeSessionReady(payload: SessionReady): SessionReady {
  const worktreeMeta =
    payload.rootCwd !== undefined
      ? { rootCwd: payload.rootCwd, worktreeBranch: payload.worktreeBranch ?? null }
      : (_worktreeMetaByCwd.get(payload.cwd) ?? { rootCwd: null, worktreeBranch: null })
  return {
    ...payload,
    rootCwd: worktreeMeta.rootCwd,
    worktreeBranch: worktreeMeta.worktreeBranch,
    sessionName: payload.sessionFile
      ? (_sessionIndex?.getSessionTitle(payload.sessionFile) ?? payload.sessionName ?? null)
      : (payload.sessionName ?? null),
  }
}

export { sessionStartSettled } from './sessionStart'
export const startSession = (cwd: string, options: StartSessionOptions = {}): Promise<void> =>
  trackSessionStart(replaceSession(cwd, options))

async function replaceSession(cwd: string, options: StartSessionOptions): Promise<void> {
  const generation = ++_replacementGeneration
  const previous = _state
  _deferredWorkspace = null

  // Clear the privileged active cwd synchronously before any await so concurrent IPC handlers
  // cannot act on the previous workspace while replacement is in flight.
  suspendSessionValues()

  const initialModel = !options.sessionFile ? (_pendingModel ?? undefined) : undefined
  const initialThinkingLevel = !options.sessionFile
    ? (_pendingThinkingLevel ?? undefined)
    : undefined
  _pendingModel = null
  _pendingThinkingLevel = null

  let readyPayload: SessionReady
  let workspacePath = options.rootCwd ?? cwd
  try {
    workspacePath = _sessionIndex
      ? await _sessionIndex.upsertWorkspace(workspacePath)
      : workspacePath
    if (!_durableMainHost) throw new Error('Durable runtime host is not initialized')
    const executionCwd = options.worktreePath ? cwd : workspacePath
    readyPayload = await _durableMainHost.startSession(executionCwd, {
      sessionFile: options.sessionFile,
      workspacePath,
      initialModel,
      initialThinkingLevel,
    })
  } catch (error) {
    if (generation === _replacementGeneration) {
      _pendingModel = null
      _pendingThinkingLevel = null
      if (previous) restoreSessionValues(previous)
    }
    throw error
  }

  if (generation !== _replacementGeneration) return
  if (options.worktreePath && options.rootCwd) {
    _worktreeMetaByCwd.set(readyPayload.cwd, {
      rootCwd: workspacePath,
      worktreeBranch: options.branchName ?? null,
    })
  }
  const ready = normalizeSessionReady({
    ...readyPayload,
    rootCwd: options.worktreePath && options.rootCwd ? workspacePath : null,
    worktreeBranch: options.worktreePath && options.rootCwd ? (options.branchName ?? null) : null,
  })
  applySessionValues(ready)
  const lateModel = getPendingModel()
  const lateThinking = getPendingThinkingLevel()
  _pendingModel = null
  _pendingThinkingLevel = null
  if (lateModel)
    _durableMainHost.sendCommand({
      type: 'set_model',
      provider: lateModel.provider,
      modelId: lateModel.modelId,
    })
  if (lateThinking) _durableMainHost.sendCommand({ type: 'set_thinking', level: lateThinking })

  if (options.worktreePath && options.rootCwd && ready.sessionId) {
    threadCwdRegistry.update(ready.sessionId, {
      root: workspacePath,
      worktreePath: options.worktreePath,
    })
    if (_sessionIndex && ready.sessionFile) {
      await upsertSessionWorktree(_sessionIndex.database, {
        sessionPath: ready.sessionFile,
        rootCwd: workspacePath,
        worktreePath: options.worktreePath,
        branchName: options.branchName ?? '',
        createdAt: Date.now(),
      })
    }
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
  return _state?.rootCwd ?? _state?.cwd ?? _deferredWorkspace ?? null
}

export async function showDeferredWorkspace(cwd: string): Promise<void> {
  const generation = _replacementGeneration
  _pendingModel = null
  _pendingThinkingLevel = null
  const workspacePath = (await _sessionIndex?.upsertWorkspace(cwd).then((p) => p ?? cwd)) ?? cwd
  const defaults = (await _durableMainHost
    ?.resolveDefaultSession(workspacePath)
    .catch(() => null)) ?? { model: null, thinkingLevel: null }
  if (generation !== _replacementGeneration || _state !== null) return
  _deferredWorkspace = workspacePath
  const ready: SessionReady = {
    cwd: workspacePath,
    sessionFile: null,
    sessionId: null,
    sessionName: null,
    model: defaults.model,
    thinkingLevel: defaults.thinkingLevel,
  }
  sendSessionReady(ready)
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
