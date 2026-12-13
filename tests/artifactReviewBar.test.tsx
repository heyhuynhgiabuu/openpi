// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FilePreviewPane } from '../src/components/FilePreviewPane'
import { useArtifactPreviewSync } from '../src/hooks/useArtifactDocuments'
import { formatFileLineCommentsPrompt } from '../src/lib/fileLineComments'
import type { FileLineComment } from '../src/lib/fileLineComments'
import type { ArtifactDocument, ArtifactUpdate } from '../src/lib/ipc'

const PLAN_PATH = '.pi/artifacts/plans/demo.md'
const WT_PATH = '.pi/artifacts/walkthroughs/demo.md'

const planDoc: ArtifactDocument = {
  kind: 'plan',
  relPath: PLAN_PATH,
  title: 'Plan: demo',
  status: 'awaiting_review',
  mtimeMs: 1,
}
const wtDoc: ArtifactDocument = {
  kind: 'walkthrough',
  relPath: WT_PATH,
  title: 'WT: demo',
  status: null,
  mtimeMs: 2,
}

const makeComment = (path = PLAN_PATH): FileLineComment => ({
  id: 'c1',
  path,
  startLine: 3,
  endLine: 3,
  side: 'current',
  source: 'file',
  comment: 'rename this step',
  snippet: 'line three',
})

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    flush()
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('ArtifactReviewBar in FilePreviewPane', () => {
  const originalOpenPi = window.openpi
  const listeners: Array<(p: ArtifactUpdate) => void> = []

  afterEach(() => {
    window.openpi = originalOpenPi
    document.body.innerHTML = ''
    listeners.length = 0
    vi.restoreAllMocks()
  })

  function mount(
    relativePath: () => string,
    initialComments: FileLineComment[] = [],
    readFile: (
      path: string,
      cwd: string
    ) => Promise<{
      content: string
      truncated: boolean
    } | null> = vi.fn(async () => ({ content: '# Doc\nline\n', truncated: false }))
  ) {
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      writable: true,
      value: {
        ...originalOpenPi,
        readFile,
        onArtifactUpdate: (cb: (p: ArtifactUpdate) => void) => {
          listeners.push(cb)
          return () => {}
        },
      },
    })
    const [isStreaming, setStreaming] = createSignal(false)
    const [lineComments, setLineComments] = createSignal<FileLineComment[]>(initialComments)
    const sent: string[] = []
    // Mirror fm.sendText: prompt text goes through the composer prefix pipeline.
    const onSendPrompt = (text: string) => {
      const prefix = formatFileLineCommentsPrompt(lineComments())
      sent.push(prefix ? `${prefix}\n\n${text}` : text)
      setLineComments([])
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const dispose = createRoot((d) => {
      const unmount = render(
        () => (
          <FilePreviewPane
            relativePath={relativePath()}
            cwd="/tmp/repo"
            workspaceName="repo"
            isStreaming={isStreaming()}
            lineComments={lineComments()}
            onSendPrompt={onSendPrompt}
            onClose={() => {}}
          />
        ),
        container
      )
      return () => {
        unmount()
        d()
      }
    })
    return { container, dispose, setStreaming, setLineComments, sent, readFile }
  }

  function pushDocs(docs: ArtifactDocument[]) {
    for (const cb of listeners) cb({ todoFiles: [], documents: docs, timestamp: Date.now() })
  }

  const bar = (el: HTMLElement) => el.querySelector('.fv-artifact-bar')
  const buttons = (el: HTMLElement) => [
    ...el.querySelectorAll<HTMLButtonElement>('.fv-artifact-bar button'),
  ]

  it('shows the plan bar, forces raw preview, and sends Proceed with file comments', async () => {
    const { container, dispose, setLineComments, sent } = mount(() => PLAN_PATH)
    await settle()

    // doc not yet known → no bar, markdown preview renders
    expect(bar(container)).toBeNull()
    expect(container.querySelector('.fv-md-preview')).not.toBeNull()

    pushDocs([planDoc])
    await settle()

    const b = bar(container)
    expect(b).not.toBeNull()
    expect(b?.textContent).toContain('Plan · awaiting_review')
    // raw CodePreview path — no markdown-rendered preview
    expect(container.querySelector('.fv-md-preview')).toBeNull()

    const btns = buttons(container)
    expect(btns.map((x) => x.textContent?.trim())).toEqual(['Send feedback', 'Proceed'])
    // no comments yet → feedback disabled, proceed enabled
    expect(btns[0].disabled).toBe(true)
    expect(btns[1].disabled).toBe(false)

    setLineComments([makeComment()])
    await settle()
    expect(btns[0].disabled).toBe(false)

    btns[1].click()
    await settle()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('<file_comment path="' + PLAN_PATH + '"')
    expect(sent[0]).toContain('rename this step')
    expect(sent[0]).toContain(`Proceed with the plan in \`${PLAN_PATH}\`.`)

    dispose()
  })

  it('Send feedback sends the revision prompt and clears comments', async () => {
    const { container, dispose, sent } = mount(() => PLAN_PATH, [makeComment()])
    pushDocs([planDoc])
    await settle()

    buttons(container)[0].click()
    await settle()
    expect(sent[0]).toContain('<file_comment')
    expect(sent[0]).toContain(
      `Revise the plan in \`${PLAN_PATH}\` per these comments, then end your turn.`
    )
    dispose()
  })

  it('disables both buttons while streaming', async () => {
    const { container, dispose, setStreaming } = mount(() => PLAN_PATH, [makeComment()])
    pushDocs([planDoc])
    setStreaming(true)
    await settle()

    const btns = buttons(container)
    expect(btns.every((b) => b.disabled)).toBe(true)
    dispose()
  })

  it('walkthrough docs show only Send feedback', async () => {
    const { container, dispose, sent } = mount(() => WT_PATH, [makeComment(WT_PATH)])
    pushDocs([wtDoc])
    await settle()

    expect(bar(container)?.textContent).toContain('Walkthrough')
    const btns = buttons(container)
    expect(btns.map((x) => x.textContent?.trim())).toEqual(['Send feedback'])
    btns[0].click()
    await settle()
    expect(sent[0]).toContain(`Address these comments on the walkthrough in \`${WT_PATH}\`.`)
    dispose()
  })

  it('plain markdown files show no bar', async () => {
    const { container, dispose } = mount(() => 'docs/notes.md')
    pushDocs([planDoc, wtDoc])
    await settle()

    expect(bar(container)).toBeNull()
    expect(container.querySelector('.fv-md-preview')).not.toBeNull()
    dispose()
  })

  it('re-reads a clean preview when the document mtime changes', async () => {
    const { dispose, readFile } = mount(() => PLAN_PATH)
    pushDocs([{ ...planDoc, mtimeMs: 10 }])
    await settle()
    expect(readFile).toHaveBeenCalledTimes(1)

    pushDocs([{ ...planDoc, mtimeMs: 20 }])
    await settle()
    expect(readFile).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('does not reload a dirty preview when the document mtime changes', async () => {
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      writable: true,
      value: {
        ...originalOpenPi,
        onArtifactUpdate: (cb: (p: ArtifactUpdate) => void) => {
          listeners.push(cb)
          return () => {}
        },
      },
    })
    const reload = vi.fn()
    const clean = { value: false }
    const dispose = createRoot((d) => {
      useArtifactPreviewSync({
        normalizedPath: () => PLAN_PATH,
        isClean: () => clean.value,
        reload,
      })
      return d
    })
    pushDocs([{ ...planDoc, mtimeMs: 10 }])
    pushDocs([{ ...planDoc, mtimeMs: 20 }])
    await settle()
    expect(reload).not.toHaveBeenCalled()

    clean.value = true
    pushDocs([{ ...planDoc, mtimeMs: 30 }])
    await settle()
    expect(reload).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('does not apply a refresh that resolves after the previewed path changed', async () => {
    type ReadResult = { content: string; truncated: boolean } | null
    const pending: Array<(result: ReadResult) => void> = []
    let deferred = false
    const readFile = vi.fn((): Promise<ReadResult> =>
      deferred
        ? new Promise<ReadResult>((resolve) => pending.push(resolve))
        : Promise.resolve({ content: '# Doc\nline\n', truncated: false })
    )
    const [relativePath, setRelativePath] = createSignal(PLAN_PATH)
    const { container, dispose } = mount(relativePath, [], readFile)
    pushDocs([{ ...planDoc, mtimeMs: 10 }])
    await settle()

    deferred = true
    pushDocs([{ ...planDoc, mtimeMs: 20 }])
    await settle()
    setRelativePath('src/other.ts')
    await settle()
    expect(pending).toHaveLength(2)

    const [staleRefresh, nextLoad] = pending.splice(0)
    staleRefresh({ content: 'STALE', truncated: false })
    nextLoad({ content: 'fresh other', truncated: false })
    await settle()

    expect(container.textContent).toContain('fresh other')
    expect(container.textContent).not.toContain('STALE')
    dispose()
  })

  it('does not apply a refresh superseded by a newer load for the same path', async () => {
    type ReadResult = { content: string; truncated: boolean } | null
    const pending: Array<(result: ReadResult) => void> = []
    let deferred = false
    const readFile = vi.fn((): Promise<ReadResult> =>
      deferred
        ? new Promise<ReadResult>((resolve) => pending.push(resolve))
        : Promise.resolve({ content: '# Doc\nline\n', truncated: false })
    )
    const [relativePath, setRelativePath] = createSignal(PLAN_PATH)
    const { container, dispose } = mount(relativePath, [], readFile)
    pushDocs([{ ...planDoc, mtimeMs: 10 }])
    await settle()

    deferred = true
    pushDocs([{ ...planDoc, mtimeMs: 20 }])
    await settle()
    setRelativePath('src/b.ts')
    await settle()
    setRelativePath(PLAN_PATH)
    await settle()
    expect(pending).toHaveLength(3)

    const [staleRefresh, cancelledLoad, newestLoad] = pending.splice(0)
    staleRefresh({ content: 'STALE', truncated: false })
    cancelledLoad({ content: 'ignored', truncated: false })
    newestLoad({ content: 'newest plan', truncated: false })
    await settle()

    expect(container.textContent).toContain('newest plan')
    expect(container.textContent).not.toContain('STALE')
    dispose()
  })
})
