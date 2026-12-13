import { createSignal } from 'solid-js'

interface ArchivePending {
  label: string
  paths: string[]
}

export function useAppArchive() {
  const [showArchived, setShowArchived] = createSignal(false)
  const [archivedSessions, setArchivedSessions] = createSignal<
    import('../lib/ipc').ArchivedSessionItem[]
  >([])
  const [pinnedSessions, setPinnedSessions] = createSignal<Set<string>>(new Set())
  const [archivePending, setArchivePending] = createSignal<ArchivePending | null>(null)
  const [archiveSkipConfirm, setArchiveSkipConfirm] = createSignal(false)

  const loadArchivedSessions = async () => {
    const items = await window.openpi.listArchivedSessions()
    setArchivedSessions(items)
  }

  const handleToggleArchived = () => {
    const next = !showArchived()
    setShowArchived(next)
    if (next) {
      void loadArchivedSessions()
    }
  }

  const handleUnarchiveSession = async (archivedPath: string) => {
    await window.openpi.unarchiveSessions([archivedPath])
    void loadArchivedSessions()
  }

  const handleDeleteArchivedSession = async (archivedPath: string) => {
    const confirmed = window.confirm(
      'Permanently delete this archived session?\n\nIt will be moved to the system Trash when possible.'
    )
    if (!confirmed) return

    const result = await window.openpi.deleteSessions([archivedPath])
    void loadArchivedSessions()
    if (result.failed > 0) {
      window.alert(
        'OpenPi could not delete this archived session. It may have already moved or be protected.'
      )
    }
  }

  const unpinSession = (path: string) => {
    setPinnedSessions((prev) => {
      if (!prev.has(path)) return prev
      const next = new Set(prev)
      next.delete(path)
      void window.openpi.setPref('pinned_sessions', JSON.stringify([...next]))
      return next
    })
  }

  const togglePinSession = (path: string) => {
    if (pinnedSessions().has(path)) {
      unpinSession(path)
      return
    }
    setPinnedSessions((prev) => {
      const next = new Set(prev)
      next.add(path)
      void window.openpi.setPref('pinned_sessions', JSON.stringify([...next]))
      return next
    })
  }

  const handleArchiveSession = async (path: string) => {
    unpinSession(path)
    await window.openpi.archiveSessions([path])
  }

  const unpinAll = (paths: string[]) => {
    for (const path of paths) unpinSession(path)
  }

  const handleArchiveGroup = (label: string, paths: string[]) => {
    if (archiveSkipConfirm()) {
      // Keep pins on sessions the archive fails on.
      void window.openpi.archiveSessions(paths).then((result) => {
        if (result.archived === paths.length) unpinAll(paths)
      })
      return
    }
    setArchivePending({ label, paths })
  }

  const handleArchiveConfirm = async (skipNext: boolean) => {
    const pending = archivePending()
    if (!pending) return
    if (skipNext) {
      setArchiveSkipConfirm(true)
      void window.openpi.setPref('archive_skip_confirm', 'true')
    }
    // Pins drop only after the archive succeeds — a cancelled or failed
    // archive keeps them.
    const result = await window.openpi.archiveSessions(pending.paths)
    if (result.archived === pending.paths.length) unpinAll(pending.paths)
    setArchivePending(null)
  }

  const handleNewSessionIn = (workspacePath: string) => {
    void window.openpi.newSession(workspacePath)
  }

  const loadPersistedPrefs = () => {
    window.openpi
      .getPref('pinned_sessions')
      .then((v) => {
        if (v) {
          try {
            // SAFETY: the pref is written by this module as a JSON string[].
            setPinnedSessions(new Set(JSON.parse(v) as string[]))
          } catch {
            /* ignore */
          }
        }
      })
      .catch(() => {})

    window.openpi
      .getPref('archive_skip_confirm')
      .then((v) => {
        if (v === 'true') setArchiveSkipConfirm(true)
      })
      .catch(() => {})
  }

  return {
    showArchived,
    archivedSessions,
    pinnedSessions,
    archivePending,
    archiveSkipConfirm,
    setShowArchived,
    setArchivedSessions,
    setPinnedSessions,
    setArchivePending,
    setArchiveSkipConfirm,
    loadArchivedSessions,
    handleToggleArchived,
    handleUnarchiveSession,
    handleDeleteArchivedSession,
    togglePinSession,
    handleArchiveSession,
    handleArchiveGroup,
    handleArchiveConfirm,
    handleNewSessionIn,
    loadPersistedPrefs,
  }
}
