import { gitStatusResultSchema, type GitStatusResult } from '../ipc'
import type { WebTabState } from './webOpenPiState'

const GIT_REFRESH_INTERVAL_MS = 5_000

/**
 * Visibility-aware client refresher for mounted Web Git panels so external or
 * agent edits appear without running a singleton daemon filesystem watcher.
 */
export function createWebGitRefresher(state: WebTabState) {
  let timer: ReturnType<typeof setInterval> | null = null
  let disposed = false
  let inFlight = false
  let statusVersion = 0
  let lastCwd: string | null = null
  let lastStatusJson: string | null = null

  const isVisible = (): boolean =>
    typeof document === 'undefined' || document.visibilityState !== 'hidden'

  const stopTimer = (): void => {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }

  const refreshNow = async (): Promise<void> => {
    if (disposed || inFlight || state.gitStatusChanged.size === 0 || !isVisible()) return
    const expectedCwd = state.activeCwd
    if (!expectedCwd) return
    const expectedGen = state.cwdGeneration
    const expectedVersion = statusVersion
    inFlight = true
    try {
      const status = await state.client.rpc(
        'git.status',
        { cwd: expectedCwd },
        gitStatusResultSchema.nullable()
      )
      if (
        disposed ||
        !status ||
        state.gitStatusChanged.size === 0 ||
        state.activeCwd !== expectedCwd ||
        state.cwdGeneration !== expectedGen ||
        statusVersion !== expectedVersion
      ) {
        return
      }
      const nextJson = JSON.stringify(status)
      if (lastCwd === expectedCwd && lastStatusJson === nextJson) return
      lastCwd = expectedCwd
      lastStatusJson = nextJson
      for (const cb of [...state.gitStatusChanged]) cb(status)
    } catch {
      // Transient refresh failures retry on the next visible tick.
    } finally {
      inFlight = false
    }
  }

  const onVisibilityChange = (): void => {
    if (!disposed && isVisible()) void refreshNow()
  }

  const syncTimer = (): void => {
    if (disposed) {
      stopTimer()
      return
    }
    const active = state.gitStatusChanged.size > 0
    if (active && timer === null) {
      timer = setInterval(() => void refreshNow(), GIT_REFRESH_INTERVAL_MS)
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange)
      }
    } else if (!active && timer !== null) {
      stopTimer()
    }
  }

  state.onActiveGitStatusEvent = (status) => {
    statusVersion += 1
    lastCwd = state.activeCwd
    lastStatusJson = JSON.stringify(status)
  }

  state.activeSessionChanged.add(() => {
    if (state.activeCwd !== lastCwd) {
      lastCwd = state.activeCwd
      lastStatusJson = null
    }
  })

  state.onDispose.add(() => {
    disposed = true
    state.onActiveGitStatusEvent = undefined
    stopTimer()
  })

  return {
    notifyMounted(): void {
      if (disposed) return
      syncTimer()
      void refreshNow()
    },
    subscribeStatus(cb: (status: GitStatusResult) => void): () => void {
      if (disposed) return () => undefined
      state.gitStatusChanged.add(cb)
      syncTimer()
      return () => {
        state.gitStatusChanged.delete(cb)
        syncTimer()
      }
    },
  }
}
