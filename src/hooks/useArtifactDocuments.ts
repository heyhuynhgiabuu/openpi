import { createMemo, createSignal, createTrackedEffect, onCleanup } from 'solid-js'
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

/**
 * The artifact doc for a previewed path plus staleness handling: when the doc's
 * mtime changes on disk, `reload` runs — but only while `isClean` (unsaved
 * preview edits are never clobbered).
 */
export function useArtifactPreviewSync(options: {
  normalizedPath: () => string
  isClean: () => boolean
  reload: () => void
}) {
  const doc = useArtifactDoc(options.normalizedPath)
  let lastMtime: number | undefined
  createTrackedEffect(() => {
    const mtime = doc()?.mtimeMs
    if (mtime === undefined) return
    const stale = lastMtime !== undefined && mtime !== lastMtime
    lastMtime = mtime
    if (stale && options.isClean()) options.reload()
  })
  return doc
}
