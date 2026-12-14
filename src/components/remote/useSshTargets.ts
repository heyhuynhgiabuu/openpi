import { createSignal } from 'solid-js'
import type { RemoteTargetSummary } from '../../lib/ipc'

export function useSshTargets(reportError: (message: string) => void) {
  const [targets, setTargets] = createSignal<RemoteTargetSummary[]>([])
  const [selectedId, setSelectedId] = createSignal<string | null>(null)
  const [remoteCwd, setRemoteCwd] = createSignal('')
  const [loaded, setLoaded] = createSignal(false)

  const selected = () => targets().find((t) => t.id === selectedId()) ?? null

  const loadTargets = async (preferId?: string) => {
    try {
      const list = await window.openpi.listRemoteTargets()
      setTargets(list)
      const prevId = selectedId()
      const candidateId = preferId ?? prevId ?? list[0]?.id ?? null
      const resolvedId = list.some((t) => t.id === candidateId)
        ? candidateId
        : (list[0]?.id ?? null)
      setSelectedId(resolvedId)
      const cur = list.find((t) => t.id === resolvedId) ?? null
      if (resolvedId !== prevId) {
        // Target switched (or the selection was deleted): never leak the old path.
        setRemoteCwd(cur?.detectedPlatform?.home ?? '')
      } else if (!remoteCwd() && cur?.detectedPlatform?.home) {
        setRemoteCwd(cur.detectedPlatform.home)
      }
    } catch (err) {
      reportError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoaded(true)
    }
  }

  return {
    targets,
    selectedId,
    setSelectedId,
    remoteCwd,
    setRemoteCwd,
    loaded,
    selected,
    loadTargets,
  }
}
