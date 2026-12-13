import { fireEvent, render } from '@solidjs/testing-library'
import { describe, expect, it, vi } from 'vitest'
import { ArchivedList } from '../src/components/sidebar/ArchivedList'
import type { ArchivedSessionItem } from '../src/lib/ipc'

function item(partial: Partial<ArchivedSessionItem> = {}): ArchivedSessionItem {
  return {
    archivedPath: '/s/old.jsonl.archived',
    originalPath: '/s/old.jsonl',
    title: 'old',
    workspaceName: 'alpha',
    archivedAt: Date.now() - 60_000,
    ...partial,
  }
}

function renderList(overrides: Partial<Parameters<typeof ArchivedList>[0]> = {}) {
  const props = {
    items: [item()],
    onBack: vi.fn(),
    onRestore: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  }
  return { props, ...render(() => <ArchivedList {...props} />) }
}

describe('ArchivedList', () => {
  it('shows an empty state when there are no archived sessions', () => {
    const { container } = renderList({ items: [] })
    expect(container.textContent).toContain('No archived sessions')
  })

  it('renders rows with the item title, workspace name and relative archived time', () => {
    const { container } = renderList({
      items: [item({ title: 'Fix the flaky gate' })],
    })
    expect(container.textContent).toContain('Fix the flaky gate')
    expect(container.textContent).toContain('alpha')
    expect(container.querySelector('.sidebar-session-time')?.textContent).toBe('1m')
  })

  it('falls back to "Untitled session" when the title is empty', () => {
    const { container } = renderList({ items: [item({ title: '' })] })
    expect(container.querySelector('.sidebar-session-title')?.textContent).toBe('Untitled session')
  })

  it('Restore calls unarchive with the archived path', () => {
    const { container, props } = renderList({
      items: [item({ archivedPath: '/s/a.jsonl.archived' })],
    })
    const restore = container.querySelector('button[aria-label="Restore session"]')
    if (!restore) throw new Error('restore button not rendered')
    fireEvent.click(restore)
    expect(props.onRestore).toHaveBeenCalledWith('/s/a.jsonl.archived')
  })

  it('Delete goes through the provided confirm path with the archived path', () => {
    const { container, props } = renderList({
      items: [item({ archivedPath: '/s/a.jsonl.archived' })],
    })
    const del = container.querySelector('button[aria-label="Delete archived session"]')
    if (!del) throw new Error('delete button not rendered')
    fireEvent.click(del)
    expect(props.onDelete).toHaveBeenCalledWith('/s/a.jsonl.archived')
  })

  it('focuses the Back button on mount so Escape works without extra navigation', () => {
    const { container } = renderList()
    const back = container.querySelector('button[aria-label="Back to sessions"]')
    if (!back) throw new Error('back button not rendered')
    expect(document.activeElement).toBe(back)
  })

  it('Back button and Escape return to the sessions view', () => {
    const { container, props } = renderList()
    const back = container.querySelector('button[aria-label="Back to sessions"]')
    if (!back) throw new Error('back button not rendered')
    fireEvent.click(back)
    expect(props.onBack).toHaveBeenCalledTimes(1)

    const list = container.querySelector('.sidebar-archived')
    if (!list) throw new Error('archived list not rendered')
    fireEvent.keyDown(list, { key: 'Escape' })
    expect(props.onBack).toHaveBeenCalledTimes(2)
  })
})
