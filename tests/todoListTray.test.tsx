import { fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { describe, expect, it } from 'vitest'
import { TodoListTray } from '../src/components/TodoListTray'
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

describe('TodoListTray', () => {
  it('renders every item with its state, not just open ones', () => {
    const { container } = render(() => <TodoListTray todoFiles={[file()]} />)
    const items = container.querySelectorAll('.todo-list-tray__item')
    expect(items).toHaveLength(3)
    const done = container.querySelectorAll('.todo-list-tray__item--done')
    expect(done).toHaveLength(1)
    expect(done[0]?.textContent).toContain('done step')
    expect(container.textContent).toContain('open step')
    expect(container.textContent).toContain('later step')
  })

  it('labels each item with its state for assistive technology', () => {
    const { container } = render(() => <TodoListTray todoFiles={[file()]} />)
    const labels = [...container.querySelectorAll('.todo-list-tray__item')].map((item) =>
      item.getAttribute('aria-label')
    )
    expect(labels).toEqual(['Completed: done step', 'Open: open step', 'Open: later step'])
  })

  it('shows done/total progress and the source file', () => {
    const { container } = render(() => <TodoListTray todoFiles={[file()]} />)
    expect(container.querySelector('.todo-list-tray__progress')?.textContent?.trim()).toBe('1/3')
    expect(container.querySelector('.todo-list-tray__source')?.textContent).toBe('TODO.md')
  })

  it('collapses and expands the item list from the header', () => {
    const { container } = render(() => <TodoListTray todoFiles={[file()]} />)
    const header = container.querySelector<HTMLButtonElement>('.todo-list-tray__header')
    if (!header) throw new Error('tray header missing')
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelectorAll('.todo-list-tray__item')).toHaveLength(3)
    fireEvent.click(header)
    flush()
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelectorAll('.todo-list-tray__item')).toHaveLength(0)
    fireEvent.click(header)
    flush()
    expect(container.querySelectorAll('.todo-list-tray__item')).toHaveLength(3)
  })

  it('hides entirely when no file has open items', () => {
    const allDone = file({ openCount: 0, items: [{ text: 'done step', checked: true }] })
    const { container } = render(() => <TodoListTray todoFiles={[allDone]} />)
    expect(container.querySelector('.todo-list-tray')).toBeNull()
  })
})
