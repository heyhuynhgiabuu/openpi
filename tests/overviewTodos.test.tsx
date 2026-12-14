import { fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { OverviewTodos } from '../src/components/workbench/OverviewTodos'
import { RightPanelOverview } from '../src/components/workbench/RightPanelOverview'
import type { TodoListFile } from '../src/lib/ipc'

function file(partial: Partial<TodoListFile> = {}): TodoListFile {
  return {
    source: 'TODO.md',
    openCount: 2,
    items: [
      { text: 'done step', checked: true },
      { text: 'open step', checked: false },
      { text: 'later step', checked: false },
    ],
    ...partial,
  }
}

function renderRightPanel(todoFiles: TodoListFile[], visibleSections?: { todos: boolean }) {
  return render(() => (
    <RightPanelOverview
      changeCount={0}
      reviewChangeCount={0}
      subagents={[]}
      todoFiles={todoFiles}
      visibleSections={visibleSections}
      onOpenReview={vi.fn()}
      onOpenFiles={vi.fn()}
      onOpenChanges={vi.fn()}
      onOpenHistory={vi.fn()}
      onOpenFileSearch={vi.fn()}
      onOpenSubagent={vi.fn()}
    />
  ))
}

describe('OverviewTodos', () => {
  it('shows aggregate completion progress', () => {
    const { container } = render(() => <OverviewTodos todoFiles={[file()]} />)

    expect(container.querySelector('.rp-overview-count')?.textContent).toBe('1/3 done')
  })

  it('marks done, current, and pending items with accessible state text', () => {
    const { container } = render(() => <OverviewTodos todoFiles={[file()]} />)

    const items = [...container.querySelectorAll('.rp-overview-todo')]
    expect(items.map((item) => item.querySelector('.rp-overview-todo-state')?.textContent)).toEqual(
      ['Completed', 'In progress', 'Pending']
    )
    expect(items[1]?.className).toContain('rp-overview-todo--doing')
    expect(items[2]?.className).toContain('rp-overview-todo--todo')
  })

  it('opens the source artifact from a TODO row', () => {
    const onOpenFile = vi.fn()
    const { getByText } = render(() => (
      <OverviewTodos todoFiles={[file()]} onOpenFile={onOpenFile} />
    ))

    fireEvent.click(getByText('open step'))
    expect(onOpenFile).toHaveBeenCalledWith('.pi/artifacts/TODO.md')
  })

  it('spins the current item only while the agent is streaming', () => {
    const idle = render(() => <OverviewTodos todoFiles={[file()]} />)
    expect(idle.container.querySelector('.rp-overview-todo-icon--spin')).toBeNull()
    idle.unmount()

    const streaming = render(() => <OverviewTodos todoFiles={[file()]} isStreaming />)
    expect(streaming.container.querySelectorAll('.rp-overview-todo-icon--spin')).toHaveLength(1)
  })

  it('collapses long lists to four rows and expands them with See all', () => {
    const longFile = file({
      items: [
        { text: 'step 1', checked: false },
        { text: 'step 2', checked: false },
        { text: 'step 3', checked: false },
        { text: 'step 4', checked: false },
        { text: 'step 5', checked: false },
        { text: 'step 6', checked: false },
      ],
    })
    const { container, getByRole } = render(() => <OverviewTodos todoFiles={[longFile]} />)

    expect(container.querySelectorAll('.rp-overview-todo')).toHaveLength(4)
    expect(container.textContent).not.toContain('step 5')

    fireEvent.click(getByRole('button', { name: 'See all' }))
    flush()
    expect(container.querySelectorAll('.rp-overview-todo')).toHaveLength(6)
    expect(container.textContent).toContain('step 6')

    fireEvent.click(getByRole('button', { name: 'See less' }))
    flush()
    expect(container.querySelectorAll('.rp-overview-todo')).toHaveLength(4)
  })

  it('keeps the current item inside the collapsed window', () => {
    const longFile = file({
      items: [
        { text: 'done 1', checked: true },
        { text: 'done 2', checked: true },
        { text: 'done 3', checked: true },
        { text: 'done 4', checked: true },
        { text: 'current step', checked: false },
        { text: 'later step', checked: false },
      ],
    })
    const { container } = render(() => <OverviewTodos todoFiles={[longFile]} />)

    expect(container.querySelectorAll('.rp-overview-todo')).toHaveLength(4)
    expect(container.textContent).toContain('current step')
  })

  it('hides the source for one file and labels multiple active files', () => {
    const single = render(() => <OverviewTodos todoFiles={[file()]} />)
    expect(single.container.textContent).not.toContain('TODO.md')
    single.unmount()

    const multiple = render(() => (
      <OverviewTodos
        todoFiles={[
          file(),
          file({
            source: 'TODO-review.md',
            items: [{ text: 'review step', checked: false }],
          }),
        ]}
      />
    ))
    expect(multiple.container.textContent).toContain('TODO.md')
    expect(multiple.container.textContent).toContain('TODO-review.md')
    expect(multiple.container.querySelectorAll('.rp-overview-todo-source')).toHaveLength(2)
  })

  it('hides when no file has open items', () => {
    const allDone = file({ openCount: 0, items: [{ text: 'done step', checked: true }] })
    const { container } = render(() => <OverviewTodos todoFiles={[allDone]} />)
    expect(container.querySelector('.rp-overview-todos')).toBeNull()
  })

  it('renders inside the Overview surface and honors the section visibility toggle', () => {
    const shown = renderRightPanel([file()])
    expect(shown.container.querySelector('.rp-overview-todos')).not.toBeNull()
    shown.unmount()

    const hidden = renderRightPanel([file()], { todos: false })
    expect(hidden.container.querySelector('.rp-overview-todos')).toBeNull()
  })
})
