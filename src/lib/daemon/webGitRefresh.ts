import { gitStatusResultSchema, type GitStatusResult } from '../ipc'
import type { WebTabState } from './webOpenPiState'

const GIT_REFRESH_INTERVAL_MS = 5_000

/**
 * Visibility-aware client refresher for mounted Web Git panels so external or
 * agent edits appear without running a singleton daemon filesystem watcher.
 */
export function createWebGitRefresher(state: WebTabState) {
  let timer: ReturnType<typeof setInterval> | null = null
  let mounted = false
  let inFlight = false
  let lastCwd: string | null = null
  let lastStatusJson: string | null = null

  const isVisible = (): boolean =>
    typeof document === 'undefined' || document.visibilityState !== 'hidden'

  const refreshNow = async (): Promise<void> => {
    if (inFlight || state.gitStatusChanged.size === 0 || !isVisible()) return
    const expectedCwd = state.activeCwd
    if (!expectedCwd) return
    const expectedGen = state.cwdGeneration
    inFlight = true
    try {
      const status = await state.client.rpc(
        'git.status',
        { cwd: expectedCwd },
        gitStatusResultSchema.nullable()
      )
      if (!status || state.activeCwd !== expectedCwd || state.cwdGeneration !== expectedGen) {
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
    if (isVisible()) void refreshNow()
  }

  const syncTimer = (): void => {
    const active = state.gitStatusChanged.size > 0 || mounted
    if (active && timer === null) {
      timer = setInterval(() => void refreshNow(), GIT_REFRESH_INTERVAL_MS)
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange)
      }
    } else if (!active && timer !== null) {
      clearInterval(timer)
      timer = null
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  }

  state.activeSessionChanged.add(() => {
    if (state.activeCwd !== lastCwd) {
      lastCwd = state.activeCwd
      lastStatusJson = null
    }
  })

  state.onDispose.add(() => {
    mounted = false
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  })

  return {
    notifyMounted(): void {
      mounted = true
      syncTimer()
      void refreshNow()
    },
    subscribeStatus(cb: (status: GitStatusResult) => void): () => void {
      state.gitStatusChanged.add(cb)
      syncTimer()
      return () => {
        state.gitStatusChanged.delete(cb)
        syncTimer()
      }
    },
  }
}
