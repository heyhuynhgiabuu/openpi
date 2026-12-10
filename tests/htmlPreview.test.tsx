import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  protocol: {
    handle: vi.fn(),
  },
}))

import {
  buildPreviewResponse,
  clearPreviewSlotsForOwner,
  disposePreviewSlot,
  extractPreviewToken,
  isActivePreviewUrl,
  MAX_PREVIEW_SLOTS,
  PREVIEW_CSP,
  PREVIEW_PERMISSIONS_POLICY,
  registerHtmlPreviewIpc,
  resetPreviewSlotsForTests,
  setPreviewSlot,
} from '../electron/services/previewProtocol'
import { isHtmlFile, isImageFile } from '../src/components/filePreviewHelpers'
import { HtmlPreview } from '../src/components/HtmlPreview'
import { HTML_PREVIEW_MAX_BYTES, IPC } from '../src/lib/ipc'

describe('previewProtocol', () => {
  afterEach(() => {
    resetPreviewSlotsForTests()
  })

  it('creates, serves with strict CSP headers, and disposes preview slots', async () => {
    const { token, url } = setPreviewSlot('<h1>Hello</h1>', 10)
    expect(url).toBe(`openpi-preview://${token}/`)
    expect(extractPreviewToken(url)).toBe(token)
    expect(isActivePreviewUrl(url)).toBe(true)

    const res = buildPreviewResponse(url)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('Content-Security-Policy')).toBe(`${PREVIEW_CSP};`)
    expect(res.headers.get('Permissions-Policy')).toBe(PREVIEW_PERMISSIONS_POLICY)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.text()).toBe('<h1>Hello</h1>')

    // Other owners cannot dispose someone else's slot
    expect(disposePreviewSlot(token, 99)).toBe(false)
    expect(isActivePreviewUrl(url)).toBe(true)

    expect(disposePreviewSlot(token, 10)).toBe(true)
    expect(isActivePreviewUrl(url)).toBe(false)
    expect(buildPreviewResponse(url).status).toBe(404)
  })

  it('rejects malformed URLs, path suffixes, query strings, and oversized HTML', () => {
    const { token } = setPreviewSlot('<p>ok</p>', 1)
    expect(extractPreviewToken(`openpi-preview://${token}/subpath`)).toBeNull()
    expect(extractPreviewToken(`openpi-preview://${token}/?x=1`)).toBeNull()
    expect(extractPreviewToken(`openpi-preview://${token}/#hash`)).toBeNull()
    expect(extractPreviewToken('https://example.com/')).toBeNull()
    expect(extractPreviewToken('openpi-preview://not-a-uuid/')).toBeNull()

    const oversized = 'a'.repeat(HTML_PREVIEW_MAX_BYTES + 1)
    expect(() => setPreviewSlot(oversized, 1)).toThrow(/byte limit/)
  })

  it('evicts oldest slots past MAX_PREVIEW_SLOTS and clears slots per owner', () => {
    const first = setPreviewSlot('<p>0</p>', 1)
    for (let i = 1; i < MAX_PREVIEW_SLOTS; i++) {
      setPreviewSlot(`<p>${i}</p>`, 1)
    }
    expect(isActivePreviewUrl(first.url)).toBe(true)

    setPreviewSlot('<p>overflow</p>', 2)
    expect(isActivePreviewUrl(first.url)).toBe(false)

    const removed = clearPreviewSlotsForOwner(1)
    expect(removed).toBe(MAX_PREVIEW_SLOTS - 1)
  })

  it('validates IPC requests with Zod and scopes disposal to event.sender.id', () => {
    const handlers = new Map<
      string,
      (event: { sender: { id: number } }, payload: unknown) => unknown
    >()
    const fakeIpc = {
      handle: vi.fn(
        (channel: string, fn: (event: { sender: { id: number } }, payload: unknown) => unknown) => {
          handlers.set(channel, fn)
        }
      ),
    }
    registerHtmlPreviewIpc(fakeIpc as never)

    const setHandler = handlers.get(IPC.SET_HTML_PREVIEW)
    const disposeHandler = handlers.get(IPC.DISPOSE_HTML_PREVIEW)
    if (!setHandler || !disposeHandler) throw new Error('Expected HTML preview IPC handlers')

    const first = setHandler({ sender: { id: 7 } }, { html: '<b>v1</b>' }) as {
      token: string
      url: string
    }
    expect(isActivePreviewUrl(first.url)).toBe(true)

    const second = setHandler(
      { sender: { id: 7 } },
      { html: '<b>v2</b>', previousToken: first.token }
    ) as { token: string; url: string }
    expect(isActivePreviewUrl(first.url)).toBe(false)
    expect(isActivePreviewUrl(second.url)).toBe(true)

    disposeHandler({ sender: { id: 7 } }, { token: second.token })
    expect(isActivePreviewUrl(second.url)).toBe(false)

    expect(() => disposeHandler({ sender: { id: 7 } }, { token: 'bad-token' })).toThrow()
  })
})

describe('filePreviewHelpers HTML detection', () => {
  it('recognizes .html/.htm while keeping .svg as image', () => {
    expect(isHtmlFile('index.html')).toBe(true)
    expect(isHtmlFile('PAGE.HTM')).toBe(true)
    expect(isHtmlFile('diagram.svg')).toBe(false)
    expect(isImageFile('diagram.svg')).toBe(true)
  })
})

describe('HtmlPreview component', () => {
  const originalOpenpi = window.openpi

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    window.openpi = originalOpenpi
  })

  it('publishes HTML immediately, renders sandboxed iframe, reloads, and disposes on unmount', async () => {
    let counter = 0
    const setHtmlPreview = vi.fn(async (_html: string, _prev?: string) => {
      counter++
      const token = `00000000-0000-4000-8000-00000000000${counter}`
      return { token, url: `openpi-preview://${token}/` }
    })
    const disposeHtmlPreview = vi.fn(async () => {})
    window.openpi = { setHtmlPreview, disposeHtmlPreview } as never

    const { container, getByRole, unmount } = render(() => (
      <HtmlPreview html="<h1>Hello</h1>" filename="demo.html" />
    ))

    await vi.waitFor(() => {
      const iframe = container.querySelector('iframe.fv-html-iframe')
      expect(iframe?.getAttribute('src')).toBe(
        'openpi-preview://00000000-0000-4000-8000-000000000001/'
      )
      expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts')
    })

    fireEvent.click(getByRole('button', { name: 'Reload HTML preview' }))
    flush()

    await vi.waitFor(() => {
      expect(setHtmlPreview).toHaveBeenCalledTimes(2)
      expect(setHtmlPreview).toHaveBeenLastCalledWith(
        '<h1>Hello</h1>',
        '00000000-0000-4000-8000-000000000001'
      )
    })

    unmount()
    expect(disposeHtmlPreview).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000002')
  })

  it('debounces subsequent updates in Split mode and surfaces IPC errors', async () => {
    vi.useFakeTimers()
    let counter = 0
    const setHtmlPreview = vi.fn(async (html: string) => {
      if (html === 'FAIL') throw new Error('Preview too large')
      counter++
      const token = `11111111-1111-4111-8111-11111111111${counter}`
      return { token, url: `openpi-preview://${token}/` }
    })
    const disposeHtmlPreview = vi.fn(async () => {})
    window.openpi = { setHtmlPreview, disposeHtmlPreview } as never

    const [html, setHtml] = createSignal('<p>initial</p>')
    const { container } = render(() => (
      <HtmlPreview html={html()} filename="split.html" debounced />
    ))

    await Promise.resolve()
    await Promise.resolve()
    expect(setHtmlPreview).toHaveBeenCalledTimes(1)

    setHtml('<p>edit 1</p>')
    flush()
    setHtml('<p>edit 2</p>')
    flush()
    expect(setHtmlPreview).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(300)
    expect(setHtmlPreview).toHaveBeenCalledTimes(2)
    expect(setHtmlPreview).toHaveBeenLastCalledWith(
      '<p>edit 2</p>',
      '11111111-1111-4111-8111-111111111111'
    )

    setHtml('FAIL')
    flush()
    await vi.advanceTimersByTimeAsync(300)
    expect(container.textContent).toContain('Preview too large')
  })
})
