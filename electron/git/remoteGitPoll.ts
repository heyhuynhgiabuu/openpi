import type { GitStatusResult } from '../../src/lib/ipc'

export interface RemoteGitPollDeps {
  getStatus: (workspaceKey: string) => Promise<GitStatusResult | null>
  onChange: (status: GitStatusResult) => void
  intervalMs?: number
}

const DEFAULT_INTERVAL_MS = 5000

export function createRemoteGitPoll(deps: RemoteGitPollDeps): {
  start(workspaceKey: string): void
  stop(): void
} {
  const intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS
  let generation = 0
  let timer: ReturnType<typeof setInterval> | null = null
  let inFlightGen: number | null = null

  const stop = (): void => {
    generation += 1
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  const poll = (workspaceKey: string, gen: number): void => {
    if (inFlightGen === gen) return
    inFlightGen = gen
    void deps
      .getStatus(workspaceKey)
      .then((status) => {
        if (gen !== generation || status === null) return
        // Emit every result like the local poll does: file contents may have changed
        // even when the status itself is identical, and listeners refresh caches on it.
        deps.onChange(status)
      })
      .catch(() => {})
      .finally(() => {
        if (inFlightGen === gen) inFlightGen = null
      })
  }

  const start = (workspaceKey: string): void => {
    stop()
    const gen = generation
    poll(workspaceKey, gen)
    timer = setInterval(() => poll(workspaceKey, gen), intervalMs)
  }

  return { start, stop }
}
