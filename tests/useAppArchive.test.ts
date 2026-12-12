import { describe, expect, it, vi } from 'vitest'
import { createRoot, flush } from 'solid-js'
import { useAppArchive } from '../src/hooks/useAppArchive'

const prefs = new Map<string, string>()
const archiveSessions = vi.fn(async () => ({ archived: 1, skipped: 0 }))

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
  it('handleArchiveGroup → confirm unpins and archives; cancel keeps the pin', async () => {
    const archive = makeArchive()
    archive.togglePinSession('/s/a.jsonl')
    flush()
    expect(archive.pinnedSessions().has('/s/a.jsonl')).toBe(true)

    // The row-menu path: group archive for a single session.
    archive.handleArchiveGroup('alpha', ['/s/a.jsonl'])
    flush()
    expect(archive.archivePending()).toEqual({ label: 'alpha', paths: ['/s/a.jsonl'] })
    // Still pinned — the pin only drops when the archive actually happens.
    expect(archive.pinnedSessions().has('/s/a.jsonl')).toBe(true)
    expect(archiveSessions).not.toHaveBeenCalled()

    // Cancel: pin survives.
    archive.setArchivePending(null)
    flush()
    expect(archive.pinnedSessions().has('/s/a.jsonl')).toBe(true)

    // Confirm: unpinned + archived.
    archive.handleArchiveGroup('alpha', ['/s/a.jsonl'])
    flush()
    await archive.handleArchiveConfirm(false)
    flush()
    expect(archive.pinnedSessions().has('/s/a.jsonl')).toBe(false)
    expect(prefs.get('pinned_sessions')).toBe('[]')
    expect(archiveSessions).toHaveBeenCalledWith(['/s/a.jsonl'])
  })

  it('the skip-confirm branch also unpins when archiving', async () => {
    const archive = makeArchive()
    archive.setArchiveSkipConfirm(true)
    archive.togglePinSession('/s/b.jsonl')
    flush()
    archive.handleArchiveGroup('alpha', ['/s/b.jsonl'])
    await vi.waitFor(() => expect(archive.pinnedSessions().has('/s/b.jsonl')).toBe(false))
    expect(archiveSessions).toHaveBeenCalledWith(['/s/b.jsonl'])
    expect(archive.archivePending()).toBeNull()
  })

  it('a failed archive keeps the pin', async () => {
    const archive = makeArchive()
    archive.togglePinSession('/s/c.jsonl')
    flush()
    archiveSessions.mockResolvedValueOnce({ archived: 0, skipped: 1 })
    archive.handleArchiveGroup('alpha', ['/s/c.jsonl'])
    flush()
    await archive.handleArchiveConfirm(false)
    flush()
    // The archive did not happen — the pin survives.
    expect(archive.pinnedSessions().has('/s/c.jsonl')).toBe(true)

    archiveSessions.mockResolvedValueOnce({ archived: 0, skipped: 1 })
    archive.setArchiveSkipConfirm(true)
    archive.handleArchiveGroup('alpha', ['/s/c.jsonl'])
    await Promise.resolve()
    flush()
    expect(archive.pinnedSessions().has('/s/c.jsonl')).toBe(true)
  })
})
