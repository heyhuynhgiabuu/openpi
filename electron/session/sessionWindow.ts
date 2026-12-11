/**
 * sessionWindow — the session host's handle on the main window, plus the last SESSION_READY
 * payload so a reloaded or reopened renderer can be re-hydrated without restarting the session.
 */

import type { BrowserWindow } from 'electron'
import { IPC, modelInfoSchema, type SessionReady } from '../../src/lib/ipc'

let mainWindow: BrowserWindow | null = null
let lastReady: SessionReady | null = null

export function setSessionHostMainWindow(win: BrowserWindow | null): void {
  mainWindow = win
}

export function sendToMainWindow(channel: string, ...args: unknown[]): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send(channel, ...args)
}

/** Send SESSION_READY and remember it for later re-hydration. */
export function sendSessionReady(ready: SessionReady): void {
  lastReady = ready
  sendToMainWindow(IPC.SESSION_READY, ready)
}

/**
 * Re-send the remembered SESSION_READY when it still describes the active workspace.
 * Returns false when there is nothing to re-send, so the caller can fall back to restore.
 */
export function resendSessionReady(activeCwd: string | null): boolean {
  if (!lastReady || activeCwd === null || lastReady.cwd !== activeCwd) return false
  sendToMainWindow(IPC.SESSION_READY, lastReady)
  return true
}

/** Keep the remembered payload in step with mid-session model, thinking, and name changes. */
export function patchSessionReadyFromEvent(
  event: { type: string } & Record<string, unknown>
): void {
  if (!lastReady) return
  if (event.type === 'model_changed') {
    const model = modelInfoSchema.safeParse(event.model)
    if (model.success) lastReady = { ...lastReady, model: model.data }
  } else if (event.type === 'thinking_changed' && typeof event.level === 'string') {
    lastReady = { ...lastReady, thinkingLevel: event.level }
  } else if (event.type === 'session_info_changed') {
    const name = typeof event.name === 'string' ? event.name : null
    lastReady = { ...lastReady, sessionName: name }
  }
}

export function resetSessionWindowForTests(): void {
  mainWindow = null
  lastReady = null
}
