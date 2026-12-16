import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditToolRow } from '../src/components/conversation/EditToolRow'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { ToolCard } from '../src/types/session'

type ResizeCallback = (entries: Array<{ contentRect: { width: number } }>) => void

const observers: Array<{ callback: ResizeCallback; observed: Element[] }> = []

class FakeResizeObserver {
  private readonly record: { callback: ResizeCallback; observed: Element[] }
  constructor(callback: ResizeCallback) {
    this.record = { callback, observed: [] }
    observers.push(this.record)
  }
  observe(el: Element) {
    this.record.observed.push(el)
  }
  disconnect() {
    this.record.observed = []
  }
  unobserve() {}
}

beforeEach(() => {
  observers.length = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const card: ToolCard = {
  toolCallId: 'e1',
  toolName: 'edit',
  args: { path: 'src/a.ts', edits: [{ oldText: 'const a = 1', newText: 'const a = 2' }] },
  output: 'ok',
  isError: false,
  streaming: false,
}

function resizeObserved(width: number) {
  for (const { callback, observed } of observers) {
    if (observed.length > 0) callback([{ contentRect: { width } }])
  }
  flush()
}

describe('EditToolRow diff layout', () => {
  it('switches to split view on a wide card that starts collapsed', () => {
    const { container } = render(() => (
      <EditToolRow
        card={card}
        displayPreferences={{ ...DEFAULT_DISPLAY_PREFERENCES, expandEditToolParts: false }}
      />
    ))
    expect(container.querySelector('.tool-diff-view')).toBeNull()

    const toggle = container.querySelector('.tool-expand-btn')
    if (!toggle) throw new Error('missing expand toggle')
    fireEvent.click(toggle)
    flush()

    const view = container.querySelector('.tool-diff-view')
    expect(view).not.toBeNull()
    expect(observers.some((o) => view !== null && o.observed.includes(view))).toBe(true)

    resizeObserved(800)
    expect(container.querySelector('.diff-split-body')).not.toBeNull()

    resizeObserved(300)
    expect(container.querySelector('.diff-split-body')).toBeNull()
  })

  it('also observes a card that starts expanded', () => {
    const { container } = render(() => (
      <EditToolRow
        card={card}
        displayPreferences={{ ...DEFAULT_DISPLAY_PREFERENCES, expandEditToolParts: true }}
      />
    ))
    flush()
    resizeObserved(800)
    expect(container.querySelector('.diff-split-body')).not.toBeNull()
  })
})
