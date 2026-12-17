import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodePreview } from '../src/components/CodePreview'

afterEach(() => {
  window.getSelection()?.removeAllRanges()
  cleanup()
})

function selectLines(
  container: HTMLElement,
  startLn: number,
  endLn: number,
  endOffsetZero = false
) {
  const startCode = container.querySelector(`[data-ln="${startLn}"] .fv-code-text`)
  const endCode = container.querySelector(`[data-ln="${endLn}"] .fv-code-text`)
  if (!startCode || !endCode) throw new Error('Missing code line nodes')
  const range = document.createRange()
  range.setStart(startCode, 0)
  if (endOffsetZero) {
    range.setEnd(endCode, 0)
  } else {
    range.setEnd(endCode, endCode.childNodes.length)
  }
  const sel = window.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
}

describe('Slice 5: CodePreview C multi-line comment shortcut', () => {
  it('opens multi-line comment box on C key and submits full range snippet', async () => {
    const onAdd = vi.fn()
    const { container } = render(() => (
      <CodePreview
        relativePath="src/demo.ts"
        filename="demo.ts"
        contents={'line 1\nline 2\nline 3\nline 4\nline 5'}
        onAddLineComment={onAdd}
      />
    ))

    selectLines(container, 2, 4)
    fireEvent.keyDown(window, { key: 'c' })
    await Promise.resolve()

    const textarea = screen.getByPlaceholderText('Comment on demo.ts:2-4…')
    expect(container.querySelectorAll('.fv-code-line--comment-range').length).toBe(3)
    fireEvent.input(textarea, { target: { value: 'Refactor this block' } })
    await Promise.resolve()
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))

    expect(onAdd).toHaveBeenCalledWith({
      path: 'src/demo.ts',
      startLine: 2,
      endLine: 4,
      side: 'current',
      source: 'file',
      comment: 'Refactor this block',
      snippet: 'line 2\nline 3\nline 4',
    })
  })

  it('trims untouched trailing line on triple-click boundary (endOffset === 0)', async () => {
    const onAdd = vi.fn()
    const { container } = render(() => (
      <CodePreview
        relativePath="src/demo.ts"
        filename="demo.ts"
        contents={'line 1\nline 2\nline 3'}
        onAddLineComment={onAdd}
      />
    ))

    selectLines(container, 2, 3, true)
    fireEvent.keyDown(window, { key: 'c' })
    await Promise.resolve()

    expect(screen.getByPlaceholderText('Comment on demo.ts:2…')).toBeTruthy()
  })

  it('ignores C when hidden, when Cmd+C is pressed, or when an input is focused', async () => {
    const onAdd = vi.fn()
    const { container, unmount } = render(() => (
      <div hidden>
        <CodePreview
          relativePath="src/demo.ts"
          filename="demo.ts"
          contents={'line 1\nline 2'}
          onAddLineComment={onAdd}
        />
      </div>
    ))

    selectLines(container, 1, 2)
    fireEvent.keyDown(window, { key: 'c' })
    await Promise.resolve()
    expect(screen.queryByRole('button', { name: 'Add comment' })).toBeNull()
    unmount()

    const { container: visible } = render(() => (
      <div>
        <input aria-label="Other input" />
        <CodePreview
          relativePath="src/demo.ts"
          filename="demo.ts"
          contents={'line 1\nline 2'}
          onAddLineComment={onAdd}
        />
      </div>
    ))
    selectLines(visible, 1, 2)
    fireEvent.keyDown(window, { key: 'c', metaKey: true })
    await Promise.resolve()
    expect(screen.queryByRole('button', { name: 'Add comment' })).toBeNull()

    const input = screen.getByLabelText('Other input')
    input.focus()
    fireEvent.keyDown(input, { key: 'c' })
    await Promise.resolve()
    expect(screen.queryByRole('button', { name: 'Add comment' })).toBeNull()
  })
})
