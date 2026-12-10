import { fireEvent, render, screen } from '@solidjs/testing-library'
import { describe, expect, it, vi } from 'vitest'
import { CodePreview } from '../src/components/CodePreview'
import type { NewFileLineComment } from '../src/lib/fileLineComments'

describe('CodePreview', () => {
  it('renders line numbers, highlights search hit lines, and submits hover line comments', async () => {
    const submitted: NewFileLineComment[] = []
    const onAddLineComment = vi.fn((comment: NewFileLineComment) => {
      submitted.push(comment)
    })

    const { container } = render(() => (
      <CodePreview
        relativePath="src/app.ts"
        filename="app.ts"
        contents={'const a = 1\nconst b = 2\nconst c = 3'}
        searchHitLines={new Set([2])}
        activeSearchLine={2}
        onAddLineComment={onAddLineComment}
      />
    ))

    const line2 = container.querySelector('[data-ln="2"]')
    expect(line2?.className).toContain('fv-code-line--hit')
    expect(line2?.className).toContain('fv-code-line--hit-active')

    const addBtn = screen.getByLabelText('Comment on line 2')
    fireEvent.click(addBtn)

    const textarea = await screen.findByPlaceholderText('Comment on app.ts:2…')
    fireEvent.input(textarea, { target: { value: 'Rename this variable' } })
    await Promise.resolve()
    fireEvent.click(screen.getByText('Add comment'))

    expect(onAddLineComment).toHaveBeenCalledTimes(1)
    expect(submitted[0]).toEqual({
      path: 'src/app.ts',
      startLine: 2,
      endLine: 2,
      side: 'current',
      source: 'file',
      comment: 'Rename this variable',
      snippet: 'const b = 2',
    })
  })
})
