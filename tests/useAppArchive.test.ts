import { describe, expect, it, vi } from 'vitest'
import { createRoot, flush } from 'solid-js'
import { useAppArchive } from '../src/hooks/useAppArchive'

const prefs = new Map<string, string>()
const archiveSessions = vi.fn(async () => ({ archived: 1, failed: 0 }))

function makeArchive() {
  // SAFETY: the hook only touches the pref and archive surfaces of the bridge.
  Object.assign(window, {
    openpi: {
      getPref: async (key: string) => prefs.get(key) ?? null,
      setPref: async (key: string, value: string) => {
        prefs.set(key, value)
      },
      archiveSessions,
      listArchivedSessions: async () => [],
      unarchiveSessions: async () => ({}),
      deleteSessions: async () => ({ deleted: 0, failed: 0 }),
    },
  })
  return createRoot(() => useAppArchive())
}

describe('useAppArchive', () => {
  it('requestArchiveSession unpins the session and goes through the confirm flow', () => {
    const archive = makeArchive()
    archive.togglePinSession('/s/a.jsonl')
    flush()
    expect(archive.pinnedSessions().has('/s/a.jsonl')).toBe(true)

    archive.requestArchiveSession('alpha', '/s/a.jsonl')
    flush()
    expect(archive.pinnedSessions().has('/s/a.jsonl')).toBe(false)
    expect(prefs.get('pinned_sessions')).toBe('[]')
    // Not yet archived — it waits on the ArchiveConfirmModal first.
    expect(archiveSessions).not.toHaveBeenCalled()
    expect(archive.archivePending()).toEqual({ label: 'alpha', paths: ['/s/a.jsonl'] })
  })
})
