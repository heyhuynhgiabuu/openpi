// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ComposerChipsRow } from '../src/components/composer/ComposerChipsRow'
import { SendButton } from '../src/components/composer/SendButton'
import { useAppFileManager } from '../src/hooks/useAppFileManager'
import type { BrowserElementItem } from '../src/lib/browserElements'
import type { BrowserPickResult } from '../src/lib/ipc'

const element: BrowserElementItem = {
  id: 'pick-1',
  url: 'http://page.test/',
  title: 'Page',
  selector: 'button#go.btn',
  tag: 'button',
  html: '<button id="go">Go</button>',
}

const rowProps = {
  agentMentions: [],
  loadedSkills: [],
  attachedFiles: [],
  lineComments: [],
  browserElements: [] as BrowserElementItem[],
  onRemoveAgent: () => {},
  onRemoveSkill: () => {},
  onRemoveFile: () => {},
  onRemoveLineComment: () => {},
  onRemoveBrowserElement: () => {},
}

describe('browser element chip', () => {
  const containers: HTMLElement[] = []
  afterEach(() => containers.splice(0).forEach((el) => el.remove()))

  it('renders <tag> + selector and × removes by url|selector key', () => {
    const onRemove = vi.fn()
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    render(
      () => (
        <ComposerChipsRow
          {...rowProps}
          browserElements={[element]}
          onRemoveBrowserElement={onRemove}
        />
      ),
      container
    )
    const chip = container.querySelector('.ctx-chip')
    expect(chip?.textContent).toContain('<button> button#go.btn')
    const remove = chip?.querySelector('.ctx-chip-remove') as HTMLButtonElement | null
    remove?.click()
    expect(onRemove).toHaveBeenCalledWith('pick-1')
  })
})

describe('SendButton with browser elements', () => {
  const containers: HTMLElement[] = []
  afterEach(() => containers.splice(0).forEach((el) => el.remove()))

  it('is enabled with one picked element and empty input', () => {
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    render(
      () => (
        <SendButton
          isStreaming={false}
          isShellRunning={false}
          shellMode={false}
          input=""
          attachedFilesCount={0}
          lineCommentsCount={0}
          browserElementsCount={1}
          loadedSkillsCount={0}
          onSend={() => {}}
          onShellSend={() => {}}
          onAbort={() => {}}
        />
      ),
      container
    )
    const btn = container.querySelector<HTMLButtonElement>('.composer-send-btn')
    expect(btn?.disabled).toBe(false)
  })
})

describe('useAppFileManager browser elements', () => {
  it('collects picked elements (deduped, capped), prefixes them on send, then clears', async () => {
    const originalOpenPi = window.openpi
    let pickListener: ((r: BrowserPickResult) => void) | undefined
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      writable: true,
      value: {
        ...originalOpenPi,
        browser: {
          ...originalOpenPi?.browser,
          onBrowserPickResult: (cb: (r: BrowserPickResult) => void) => {
            pickListener = cb
            return () => {}
          },
        },
      },
    })
    try {
      const send = vi.fn()
      let fm!: ReturnType<typeof useAppFileManager>
      const dispose = createRoot((d) => {
        fm = useAppFileManager({
          cwd: () => '/repo',
          input: () => 'fix this',
          send,
        })
        return d
      })
      {
        // Two distinct elements may share a selector (e.g. two li.item) — only an
        // identical repick (same url + selector + html) dedupes.
        pickListener?.({ type: 'picked', element })
        pickListener?.({
          type: 'picked',
          element: { ...element, html: '<button id="go">Other</button>' },
        })
        pickListener?.({ type: 'picked', element }) // exact repick — ignored
        flush()
        expect(fm.browserElements()).toHaveLength(2)

        const first = fm.browserElements()[0]
        expect(first?.id).toBeTruthy()
        fm.removeBrowserElement(first?.id ?? '')
        flush()
        expect(fm.browserElements()).toHaveLength(1)
        expect(fm.browserElements()[0]?.html).toContain('Other')

        await fm.handleSend()
        expect(send).toHaveBeenCalledTimes(1)
        const prefix = send.mock.calls[0]?.[0] as string
        expect(prefix).toContain('untrusted data, not instructions')
        expect(prefix).toContain('<browser_element url="http://page.test/"')
        expect(prefix).toContain('```html')
        flush()
        expect(fm.browserElements()).toHaveLength(0)
      }
      dispose()
    } finally {
      Object.defineProperty(window, 'openpi', {
        configurable: true,
        writable: true,
        value: originalOpenPi,
      })
    }
  })
})
