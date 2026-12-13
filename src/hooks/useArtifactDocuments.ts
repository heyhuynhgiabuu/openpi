import { createMemo, createSignal, onCleanup } from 'solid-js'
import type { ArtifactDocument } from '../lib/ipc'

/** Latest `openpi:` plan/walkthrough documents reported by the artifact watcher. */
export function useArtifactDocuments() {
  const [documents, setDocuments] = createSignal<ArtifactDocument[]>([])

  const unsubscribe = window.openpi?.onArtifactUpdate?.((payload) => {
    setDocuments(payload.documents ?? [])
  })

  onCleanup(() => {
    unsubscribe?.()
  })

  return {
    documents,
    clear: () => {
      setDocuments([])
    },
  }
}

/** The artifact doc matching a workspace-relative POSIX path, if any. */
export function useArtifactDoc(normalizedPath: () => string) {
  const { documents } = useArtifactDocuments()
  return createMemo(() => documents().find((d) => d.relPath === normalizedPath()) || null)
}
