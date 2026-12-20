import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResizeHandle } from '../src/components/ResizeHandle'

afterEach(() => {
  cleanup()
})

describe('ResizeHandle', () => {
  it('supports keyboard resizing for horizontal handles with Shift acceleration', () => {
    const onResize = vi.fn()
    const onResizeEnd = vi.fn()
    const { getByRole } = render(() => (
      <ResizeHandle direction="horizontal" onResize={onResize} onResizeEnd={onResizeEnd} />
    ))

    const handle = getByRole('separator')
    expect(handle.getAttribute('tabindex')).toBe('0')
    expect(handle.getAttribute('aria-label')).toBe('Resize panel horizontally')
    expect(handle.getAttribute('aria-orientation')).toBe('vertical')

    const right = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    })
    handle.dispatchEvent(right)
    expect(right.defaultPrevented).toBe(true)
    expect(onResize).toHaveBeenLastCalledWith(16)

    const shiftLeft = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    handle.dispatchEvent(shiftLeft)
    expect(shiftLeft.defaultPrevented).toBe(true)
    expect(onResize).toHaveBeenLastCalledWith(-48)
    expect(onResizeEnd).toHaveBeenCalledTimes(2)

    fireEvent.keyDown(handle, { key: 'ArrowUp' })
    expect(onResize).toHaveBeenCalledTimes(2)
  })

  it('supports keyboard resizing and custom aria-label for vertical handles', () => {
    const onResize = vi.fn()
    const onResizeEnd = vi.fn()
    const { getByRole } = render(() => (
      <ResizeHandle
        direction="vertical"
        ariaLabel="Resize terminal panel"
        onResize={onResize}
        onResizeEnd={onResizeEnd}
      />
    ))

    const handle = getByRole('separator')
    expect(handle.getAttribute('aria-label')).toBe('Resize terminal panel')
    expect(handle.getAttribute('aria-orientation')).toBe('horizontal')

    const down = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    handle.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    expect(onResize).toHaveBeenLastCalledWith(16)

    const up = new KeyboardEvent('keydown', {
      key: 'ArrowUp',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    handle.dispatchEvent(up)
    expect(up.defaultPrevented).toBe(true)
    expect(onResize).toHaveBeenLastCalledWith(-48)
    expect(onResizeEnd).toHaveBeenCalledTimes(2)
  })
})
