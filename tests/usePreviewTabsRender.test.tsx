// @vitest-environment jsdom
import { flush, For, onCleanup } from 'solid-js'
import { render } from '@solidjs/web'
import { describe, expect, it } from 'vitest'
import { usePreviewTabs } from '../src/hooks/usePreviewTabs'

describe('renameFileInPreviews pane remounting', () => {
  it('disposes the stale target pane so the renamed file remounts', () => {
    const mounts: string[] = []
    const disposed: string[] = []
    const holder: { tabs?: ReturnType<typeof usePreviewTabs> } = {}

    const dispose = render(() => {
      const tabs = usePreviewTabs()
      holder.tabs = tabs
      return (
        <For each={tabs.openFiles()}>
          {(p) => {
            mounts.push(p)
            onCleanup(() => disposed.push(p))
            return null
          }}
        </For>
      )
    }, document.createElement('div'))

    const tabs = holder.tabs
    if (!tabs) throw new Error('Expected the hook to mount')
    try {
      tabs.setOpenFiles(['b.ts', 'a.ts'])
      tabs.setActiveFileIdx(0)
      flush()
      expect(mounts).toEqual(['b.ts', 'a.ts'])

      tabs.renameFileInPreviews('a.ts', 'b.ts')
      flush()

      expect(disposed).toContain('b.ts')
      expect(mounts.filter((p) => p === 'b.ts')).toHaveLength(2)
      expect(tabs.openFiles()).toEqual(['b.ts'])
      expect(tabs.activeFileIdx()).toBe(0)
    } finally {
      dispose()
    }
  })
})
