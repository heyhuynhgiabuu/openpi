import { fireEvent, render } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useFilePreviewHotkeys } from '../src/components/filePreviewHelpers'

const platform = vi.hoisted(() => ({ mac: true }))
vi.mock('../src/lib/shortcutFormat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/shortcutFormat')>()),
  isMacPlatform: () => platform.mac,
}))

function setup(opts: { findOpen?: boolean; background?: boolean } = {}) {
  const onClose = vi.fn()
  const onSave = vi.fn(async () => {})
  const openFindBar = vi.fn()
  const closeFindBar = vi.fn()
  let paneRef: HTMLElement | undefined
  function Harness() {
    useFilePreviewHotkeys({
      getPaneRef: () => paneRef,
      isBackground: () => opts.background === true,
      find: {
        findOpen: () => opts.findOpen === true,
        openFindBar,
        closeFindBar,
        setFindCaseSensitive: vi.fn(),
        setFindWholeWord: vi.fn(),
        setFindRegex: vi.fn(),
        setFindMatchIndex: vi.fn(),
      },
      onSave,
      onClose,
    })
    return (
      <div>
        <div
          ref={(el) => {
            paneRef = el
          }}
        >
          <button type="button">in pane</button>
        </div>
        <textarea aria-label="composer" />
      </div>
    )
  }
  const view = render(() => <Harness />)
  return {
    ...view,
    inPane: view.getByText('in pane'),
    outside: view.getByLabelText('composer'),
    onClose,
    onSave,
    openFindBar,
    closeFindBar,
  }
}

describe('file preview hotkeys scope', () => {
  afterEach(() => {
    platform.mac = true
  })

  it('Escape outside the pane leaves the file tab open', () => {
    const { outside, onClose } = setup()
    fireEvent.keyDown(outside, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Escape inside the pane still closes it, unless something already handled it', () => {
    const { inPane, onClose } = setup()
    const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    handled.preventDefault()
    inPane.dispatchEvent(handled)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(inPane, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape with nothing focused (after clicking preview text) still closes it', () => {
    const { onClose } = setup()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape outside the pane leaves an open Find bar alone too', () => {
    const { outside, onClose, closeFindBar } = setup({ findOpen: true })
    fireEvent.keyDown(outside, { key: 'Escape' })
    expect(closeFindBar).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Escape with nothing focused does not close the file while a dialog is open', () => {
    const { onClose } = setup()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    try {
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(onClose).not.toHaveBeenCalled()
    } finally {
      dialog.remove()
    }
  })

  it('a background preview ignores Escape', () => {
    const { inPane, onClose } = setup({ background: true })
    fireEvent.keyDown(inPane, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('on macOS, Ctrl+F and Ctrl+S are left alone and Cmd+F/Cmd+S still work', () => {
    const { outside, inPane, openFindBar, onSave } = setup()
    fireEvent.keyDown(outside, { key: 'f', ctrlKey: true })
    fireEvent.keyDown(inPane, { key: 'f', ctrlKey: true })
    fireEvent.keyDown(outside, { key: 's', ctrlKey: true })
    expect(openFindBar).not.toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()
    fireEvent.keyDown(inPane, { key: 'f', metaKey: true })
    fireEvent.keyDown(inPane, { key: 's', metaKey: true })
    expect(openFindBar).toHaveBeenCalled()
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('elsewhere, Ctrl is the modifier', () => {
    platform.mac = false
    const { inPane, openFindBar, onSave } = setup()
    fireEvent.keyDown(inPane, { key: 'f', ctrlKey: true })
    fireEvent.keyDown(inPane, { key: 's', ctrlKey: true })
    expect(openFindBar).toHaveBeenCalled()
    expect(onSave).toHaveBeenCalledTimes(1)
  })
})
