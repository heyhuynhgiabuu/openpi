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

function renderExpanded(todoFile = file()) {
  const result = render(() => <TodoListTray todoFiles={[todoFile]} />)
  const header = result.container.querySelector<HTMLButtonElement>('.todo-list-tray__header')
  if (!header) throw new Error('tray header missing')
  fireEvent.click(header)
  flush()
  return { ...result, header }
}

describe('TodoListTray', () => {
  it('starts collapsed with progress and the current task in the header', () => {
    const { container } = render(() => <TodoListTray todoFiles={[file()]} />)
    const header = container.querySelector('.todo-list-tray__header')
    expect(header?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.todo-list-tray__progress')?.textContent?.trim()).toBe('1/3')
    expect(container.querySelector('.todo-list-tray__current')?.textContent).toBe('open step')
    expect(container.querySelectorAll('.todo-list-tray__item')).toHaveLength(0)
  })

  it('marks done, the first open item as doing, and the rest as todo', () => {
    const { container } = renderExpanded()
    const states = [...container.querySelectorAll('.todo-list-tray__item')].map((item) =>
      item.className.replace('todo-list-tray__item ', '')
    )
    expect(states).toEqual([
      'todo-list-tray__item--done',
      'todo-list-tray__item--doing',
      'todo-list-tray__item--todo',
    ])
  })

  it('spins the current item only while the agent is streaming', () => {
    const idle = renderExpanded()
    expect(idle.container.querySelector('.todo-list-tray__icon--spin')).toBeNull()
    idle.unmount()
    const result = render(() => <TodoListTray todoFiles={[file()]} isStreaming />)
    const header = result.container.querySelector<HTMLButtonElement>('.todo-list-tray__header')
    if (!header) throw new Error('tray header missing')
    fireEvent.click(header)
    flush()
    const spinning = result.container.querySelectorAll('.todo-list-tray__icon--spin')
    expect(spinning).toHaveLength(1)
    expect(spinning[0]?.closest('li')?.className).toContain('todo-list-tray__item--doing')
  })

  it('labels each item with its state for assistive technology', () => {
    const { container } = renderExpanded()
    const labels = [...container.querySelectorAll('.todo-list-tray__item')].map((item) =>
      item.getAttribute('aria-label')
    )
    expect(labels).toEqual([
      'Completed: done step',
      'In progress: open step',
      'Pending: later step',
    ])
  })

  it('collapses again from the header', () => {
    const { container, header } = renderExpanded()
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelectorAll('.todo-list-tray__item')).toHaveLength(3)
    fireEvent.click(header)
    flush()
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelectorAll('.todo-list-tray__item')).toHaveLength(0)
  })

  it('hides entirely when no file has open items', () => {
    const allDone = file({ openCount: 0, items: [{ text: 'done step', checked: true }] })
    const { container } = render(() => <TodoListTray todoFiles={[allDone]} />)
    expect(container.querySelector('.todo-list-tray')).toBeNull()
  })
})
