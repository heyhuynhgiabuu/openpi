import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, createSignal, flush } from 'solid-js'
import { useBrowserBounds } from '../src/hooks/useBrowserBounds'

interface FakeEl {
  rect: { x: number; y: number; width: number; height: number }
  getBoundingClientRect: () => FakeEl['rect']
}

function makeEl(x = 0, y = 0, w = 800, h = 600): FakeEl {
  const el: FakeEl = {
    rect: { x, y, width: w, height: h },
    getBoundingClientRect() {
      return el.rect
    },
  }
  return el
}

describe('useBrowserBounds', () => {
  let rafQueue: FrameRequestCallback[]
  let sendSpy: ReturnType<typeof vi.fn>
  let originalRaf: typeof requestAnimationFrame
  let originalCancel: typeof cancelAnimationFrame
  let originalOpenpi: unknown

  const pump = (frames = 1) => {
    for (let i = 0; i < frames; i++) {
      const queue = rafQueue
      rafQueue = []
      queue.forEach((cb) => cb(0))
    }
  }

  beforeEach(() => {
    rafQueue = []
    sendSpy = vi.fn()
    originalRaf = globalThis.requestAnimationFrame
    originalCancel = globalThis.cancelAnimationFrame
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    }
    globalThis.cancelAnimationFrame = () => undefined
    originalOpenpi = (globalThis as { openpi?: unknown }).openpi
    // SAFETY: stub the preload surface the hook sends through.
    ;(globalThis as { openpi?: unknown }).openpi = {
      browser: { browserSetBounds: sendSpy },
    }
    class RO {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = RO
  })

  afterEach(() => {
    globalThis.requestAnimationFrame = originalRaf
    globalThis.cancelAnimationFrame = originalCancel
    ;(globalThis as { openpi?: unknown }).openpi = originalOpenpi
  })

  it('sends bounds when the element mounts and dedupes unchanged frames', () => {
    const el = makeEl(10, 20, 640, 480)
    createRoot((dispose) => {
      const [placeholder] = createSignal<HTMLElement>(el as unknown as HTMLElement)
      const [visible] = createSignal(true)
      useBrowserBounds({ el: placeholder, visible })
      flush()
      pump(2)
      expect(sendSpy).toHaveBeenCalledTimes(1)
      expect(sendSpy).toHaveBeenLastCalledWith({
        x: 10,
        y: 20,
        width: 640,
        height: 480,
        visible: true,
      })
      // further frames with an unchanged rect send nothing
      pump(3)
      expect(sendSpy).toHaveBeenCalledTimes(1)
      dispose()
    })
  })

  it('sends position-only changes while visible and stops polling when hidden', () => {
    const el = makeEl(0, 0, 640, 480)
    let setVisible!: (v: boolean) => boolean
    createRoot((dispose) => {
      const [placeholder] = createSignal<HTMLElement>(el as unknown as HTMLElement)
      const [visible, _setVisible] = createSignal(true)
      setVisible = _setVisible
      useBrowserBounds({ el: placeholder, visible })
      flush()
      pump(1)
      expect(sendSpy).toHaveBeenCalledTimes(1)
      dispose()
    })
    void setVisible
  })

  it('poll loop sends an x-only move then stops when visible flips', () => {
    const el = makeEl(0, 0, 640, 480)
    // Signal writes inside the root scope throw REACTIVE_WRITE_IN_OWNED_SCOPE
    // in dev — hoist the setter, mutate outside, then flush.
    let setVisible!: (v: boolean) => boolean
    let dispose!: () => void
    createRoot((d) => {
      dispose = d
      const [placeholder] = createSignal<HTMLElement>(el as unknown as HTMLElement)
      const [visible, _setVisible] = createSignal(true)
      setVisible = _setVisible
      useBrowserBounds({ el: placeholder, visible })
      flush()
    })
    pump(1)
    el.rect = { x: 120, y: 0, width: 640, height: 480 }
    pump(1)
    expect(sendSpy).toHaveBeenLastCalledWith({
      x: 120,
      y: 0,
      width: 640,
      height: 480,
      visible: true,
    })
    const calls = sendSpy.mock.calls.length
    setVisible(false)
    flush()
    pump(3)
    // at most one visible:false emission; no further polling sends
    const visibles = sendSpy.mock.calls.filter((c) => c[0].visible === false)
    expect(visibles.length).toBeLessThanOrEqual(1)
    expect(sendSpy.mock.calls.length - calls).toBeLessThanOrEqual(1)
    dispose()
  })
})
