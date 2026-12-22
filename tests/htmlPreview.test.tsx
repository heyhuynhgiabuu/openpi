import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isHtmlFile, isImageFile } from '../src/components/filePreviewHelpers'
import { HtmlPreview } from '../src/components/HtmlPreview'
import { HTML_PREVIEW_MAX_BYTES } from '../src/lib/ipc'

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
