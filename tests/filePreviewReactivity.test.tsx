// @vitest-environment jsdom
import { createMemo, createRoot, createSignal, flush, Show } from 'solid-js'
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@pierre/diffs', () => {
  class MockFileDiff {
    render() {}
    setOptions() {}
    setSelectedLines() {}
    cleanUp() {}
  }
  return {
    FileDiff: MockFileDiff,
    parseDiffFromFile: () => ({ name: 'README.md' }),
    parsePatchFiles: () => [{ files: [{ name: 'README.md' }] }],
  }
})

import { FilePreviewPane } from '../src/components/FilePreviewPane'
import { ReviewPane } from '../src/components/review/ReviewPane'
import { FileIcon } from '../src/lib/fileIcons'

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    flush()
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('SolidJS 2.0 dev-mode Review -> FilePreviewPane reactivity', () => {
  const originalOpenPi = window.openpi

  afterEach(() => {
    window.openpi = originalOpenPi
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('unmounting ReviewPane does not halt Solid 2.0 reactivity when opening FilePreviewPane', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const getStatus = vi.fn(async () => ({
      files: [{ path: 'README.md', status: 'M', staged: false, added: 2, removed: 0 }],
      totalAdded: 2,
      totalRemoved: 0,
      branch: 'main',
    }))
    const getDiff = vi.fn(async () => ({
      path: 'README.md',
      oldContent: '# Old\n',
      newContent: '# OpenPi\n',
      rawPatch: '@@ -1 +1 @@\n-# Old\n+# OpenPi\n',
    }))
    const readFile = vi.fn(async () => ({
      content: '# OpenPi Preview Content\n',
      truncated: false,
    }))

    Object.defineProperty(window, 'openpi', {
      configurable: true,
      writable: true,
      value: {
        ...originalOpenPi,
        readFile,
        git: {
          ...originalOpenPi?.git,
          getStatus,
          getDiff,
          onStatusChanged: () => () => {},
        },
      },
    })

    const container = document.createElement('div')
    document.body.appendChild(container)

    let setTab!: (tab: 'review' | 'preview') => void
    const dispose = createRoot((d) => {
      const [tab, updateTab] = createSignal<'review' | 'preview'>('review')
      const [searchOpen] = createSignal(false)
      const [findOpen] = createSignal(false)
      const isActive = () => tab() === 'preview'
      const isBackground = createMemo(() => searchOpen() || !isActive())
      const isFindOpen = createMemo(() => isActive() && findOpen())
      setTab = updateTab
      const unmount = render(
        () => (
          <div>
            <Show when={tab() === 'review'}>
              <ReviewPane
                cwd="/tmp/repo"
                source="git"
                onSourceChange={() => {}}
                agentReview={{
                  changes: [],
                  error: null,
                  keep: async () => {},
                  revert: async () => {},
                  keepHunk: async () => {},
                  revertHunk: async () => {},
                  revertAll: async () => {},
                  clear: async () => {},
                }}
                comments={[]}
                onAddComment={() => {}}
                onRemoveComment={() => {}}
                fileContentFor={() => null}
                ensureFileContent={async () => null}
              />
            </Show>
            <Show when={tab() === 'preview'}>
              <FileIcon name="README.md" size={14} />
              <FilePreviewPane
                relativePath="README.md"
                cwd="/tmp/repo"
                workspaceName="repo"
                background={isBackground()}
                findOpen={isFindOpen()}
                onClose={() => {}}
              />
            </Show>
          </div>
        ),
        container
      )
      return () => {
        unmount()
        d()
      }
    })

    await settle()
    expect(getStatus).toHaveBeenCalled()
    expect(getDiff).toHaveBeenCalled()

    // Switch from ReviewPane to FilePreviewPane — previously threw REACTIVE_WRITE_IN_OWNED_SCOPE
    // inside GitDiffRenderer's onCleanup and permanently halted all Solid 2.0 reactivity.
    setTab('preview')
    await settle()

    expect(readFile).toHaveBeenCalledWith('README.md', '/tmp/repo')
    expect(container.textContent).not.toContain('Loading…')
    expect(container.textContent).toContain('README.md')

    const devErrors = errorSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .filter(
        (msg) => msg.includes('REACTIVE_WRITE_IN_OWNED_SCOPE') || msg.includes('REACTIVITY_HALTED')
      )
    expect(devErrors).toEqual([])

    dispose()
  })

  it('exits Loading state cleanly when window.openpi.readFile rejects', async () => {
    const readFile = vi.fn(async () => {
      throw new Error('EACCES: permission denied')
    })
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      writable: true,
      value: {
        ...originalOpenPi,
        readFile,
      },
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const unmount = render(
      () => (
        <FilePreviewPane
          relativePath="secret.txt"
          cwd="/tmp/repo"
          workspaceName="repo"
          onClose={() => {}}
        />
      ),
      container
    )

    await settle()
    expect(readFile).toHaveBeenCalledWith('secret.txt', '/tmp/repo')
    expect(container.textContent).not.toContain('Loading…')
    unmount()
  })
})
