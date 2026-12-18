import type { SetOrchestrator } from '../../src/lib/ipc'

/**
 * Pending model, thinking, and Orchestrator selections chosen on a deferred workspace
 * before a durable session is created. Cleared on workspace switch and consumed once
 * by `replaceSession`.
 */

let _pendingModel: { provider: string; modelId: string } | null = null
let _pendingThinkingLevel: string | null = null
let _pendingOrchestrator: SetOrchestrator | null = null

export const getPendingModel = () => _pendingModel
export const setPendingModel = (model: { provider: string; modelId: string } | null): void => {
  _pendingModel = model
  if (model !== null) _pendingOrchestrator = null
}

export const getPendingThinkingLevel = () => _pendingThinkingLevel
export const setPendingThinkingLevel = (level: string | null): void => {
  _pendingThinkingLevel = level
}

export const getPendingOrchestrator = () => _pendingOrchestrator
export const setPendingOrchestrator = (orch: SetOrchestrator | null): void => {
  _pendingOrchestrator = orch
}

export function clearPendingSessionState(): void {
  _pendingModel = null
  _pendingThinkingLevel = null
  _pendingOrchestrator = null
}

export function consumePendingSessionState() {
  const snapshot = {
    model: _pendingModel,
    thinkingLevel: _pendingThinkingLevel,
    orchestrator: _pendingOrchestrator,
  }
  clearPendingSessionState()
  return snapshot
}
