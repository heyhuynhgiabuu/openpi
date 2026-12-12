import { createRoot, flush } from 'solid-js'
import { describe, expect, it } from 'vitest'
import { usePreviewTabs } from '../src/hooks/usePreviewTabs'
import { makeDiffPreviewTab } from '../src/lib/previewTabs'

function withTabs(
  files: string[],
  active: number,
  run: (tabs: ReturnType<typeof usePreviewTabs>) => void
): void {
  const root = createRoot((dispose) => ({ tabs: usePreviewTabs(), dispose }))
  try {
    root.tabs.setOpenFiles(files)
    root.tabs.setActiveFileIdx(active)
    flush()
    run(root.tabs)
  } finally {
    root.dispose()
  }
}

describe('renameFileInPreviews', () => {
  it('collapses a stale target tab and keeps the renamed tab active', () => {
    withTabs(['b.ts', 'a.ts'], 1, (tabs) => {
      tabs.renameFileInPreviews('a.ts', 'b.ts')
      flush()
      expect(tabs.openFiles()).toEqual(['b.ts'])
      expect(tabs.activeFileIdx()).toBe(0)
    })
  })

  it('drops a stale target tab while the active tab is the stale one', () => {
    withTabs(['b.ts', 'x.ts', 'a.ts'], 0, (tabs) => {
      tabs.renameFileInPreviews('a.ts', 'b.ts')
      flush()
      expect(tabs.openFiles()).toEqual(['x.ts', 'b.ts'])
      expect(tabs.openFiles()[tabs.activeFileIdx()]).toBe('b.ts')
    })
  })

  it('keeps an unrelated active tab selected', () => {
    withTabs(['b.ts', 'x.ts', 'a.ts'], 1, (tabs) => {
      tabs.renameFileInPreviews('a.ts', 'b.ts')
      flush()
      expect(tabs.openFiles()).toEqual(['x.ts', 'b.ts'])
      expect(tabs.openFiles()[tabs.activeFileIdx()]).toBe('x.ts')
    })
  })

  it('renames children of a renamed directory but not prefix lookalikes', () => {
    withTabs(['src/a.ts', 'srcx.ts'], 0, (tabs) => {
      tabs.renameFileInPreviews('src', 'lib')
      flush()
      expect(tabs.openFiles()).toEqual(['lib/a.ts', 'srcx.ts'])
      expect(tabs.activeFileIdx()).toBe(0)
    })
  })

  it('leaves special preview tabs untouched', () => {
    const diff = makeDiffPreviewTab()
    withTabs([diff, 'a.ts'], 0, (tabs) => {
      tabs.renameFileInPreviews('a.ts', 'b.ts')
      flush()
      expect(tabs.openFiles()).toEqual([diff, 'b.ts'])
      expect(tabs.openFiles()[tabs.activeFileIdx()]).toBe(diff)
    })
  })

  it('still performs a plain rename', () => {
    withTabs(['a.ts', 'c.ts'], 1, (tabs) => {
      tabs.renameFileInPreviews('a.ts', 'b.ts')
      flush()
      expect(tabs.openFiles()).toEqual(['b.ts', 'c.ts'])
      expect(tabs.openFiles()[tabs.activeFileIdx()]).toBe('c.ts')
    })
  })
})

describe('closing preview tabs', () => {
  it('keeps the active file when a tab before it closes', () => {
    withTabs(['a.ts', 'b.ts', 'c.ts'], 1, (tabs) => {
      tabs.closeFile(0)
      flush()
      expect(tabs.openFiles()).toEqual(['b.ts', 'c.ts'])
      expect(tabs.openFiles()[tabs.activeFileIdx()]).toBe('b.ts')
    })
  })

  it('keeps the active file when a deleted file before it closes its tab', () => {
    withTabs(['a.ts', 'b.ts', 'c.ts'], 1, (tabs) => {
      tabs.closeDeletedFilePreviews('a.ts', false)
      flush()
      expect(tabs.openFiles()[tabs.activeFileIdx()]).toBe('b.ts')
    })
  })
})
