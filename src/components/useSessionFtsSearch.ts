import { createSignal, createTrackedEffect, onSettled } from 'solid-js'
import type { SessionSearchHit } from '../lib/ipc/sessionSearch'
import { SESSION_SEARCH_MAX_QUERY_LEN } from '../lib/ipc/sessionSearch'

const SEARCH_DEBOUNCE_MS = 120

/**
 * Debounced FTS5 session-content search hook for the command palette.
 * Safe no-op when the runtime adapter does not expose `searchSessionsFts`.
 */
export function useSessionFtsSearch(getQuery: () => string, getCwd: () => string | null) {
  const [hits, setHits] = createSignal<SessionSearchHit[]>([])
  let mounted = true
  let requestId = 0

  onSettled(() => {
    mounted = true
    return () => {
      mounted = false
    }
  })

  createTrackedEffect(() => {
    const q = getQuery().trim()
    const cwd = getCwd()
    const currentId = ++requestId
    const searchFn = window.openpi.searchSessionsFts
    setHits([])
    if (!q || q.length < 2 || !searchFn) return
    const boundedQuery = q.slice(0, SESSION_SEARCH_MAX_QUERY_LEN)
    const timer = setTimeout(() => {
      void searchFn({ query: boundedQuery, workspacePath: cwd || undefined, limit: 8 })
        .then((next) => {
          if (!mounted || currentId !== requestId) return
          setHits(next)
        })
        .catch(() => {
          if (!mounted || currentId !== requestId) return
          setHits([])
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  })

  return hits
}
