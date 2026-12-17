import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TopBarMoreMenu } from '../src/components/TopBarMoreMenu'
import { ForkedFromBanner } from '../src/components/workbench/ForkedFromBanner'

afterEach(() => cleanup())

describe('Slice 4: Forking v2 UI', () => {
  it('renders clickable ForkedFromBanner when parent is available', () => {
    const onOpenParent = vi.fn()
    render(() => (
      <ForkedFromBanner
        info={{
          parentSessionPath: 'durable://1',
          parentTitle: 'Design review',
          available: true,
          archived: false,
        }}
        onOpenParent={onOpenParent}
      />
    ))

    const link = screen.getByRole('button', { name: 'Design review' })
    fireEvent.click(link)
    expect(onOpenParent).toHaveBeenCalledWith('durable://1')
  })

  it('renders muted non-clickable archived and deleted states in ForkedFromBanner', () => {
    const onOpenParent = vi.fn()
    const { unmount } = render(() => (
      <ForkedFromBanner
        info={{
          parentSessionPath: 'durable://2',
          parentTitle: 'Old thread',
          available: false,
          archived: true,
        }}
        onOpenParent={onOpenParent}
      />
    ))
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('Old thread (archived)')).toBeTruthy()
    unmount()

    render(() => (
      <ForkedFromBanner
        info={{
          parentSessionPath: 'durable://3',
          parentTitle: null,
          available: false,
          archived: false,
        }}
        onOpenParent={onOpenParent}
      />
    ))
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('deleted session')).toBeTruthy()
  })

  it('disables Fork Session in TopBarMoreMenu when canFork is false and invokes it when enabled', async () => {
    const onFork = vi.fn()
    const { unmount } = render(() => (
      <TopBarMoreMenu
        sessionName="Empty"
        sessionPath="durable://1"
        workspacePath="/tmp/ws"
        isPinned={false}
        onRename={vi.fn()}
        onForkSession={onFork}
        canFork={false}
        onNewSession={vi.fn()}
      />
    ))

    fireEvent.click(screen.getByRole('button', { name: /More session actions/i }))
    await Promise.resolve()
    const disabledItem = screen.getByRole('menuitem', { name: /Fork Session/i })
    expect((disabledItem as HTMLButtonElement).disabled).toBe(true)
    unmount()

    render(() => (
      <TopBarMoreMenu
        sessionName="Ready"
        sessionPath="durable://1"
        workspacePath="/tmp/ws"
        isPinned={false}
        onRename={vi.fn()}
        onForkSession={onFork}
        canFork={true}
        onNewSession={vi.fn()}
      />
    ))

    fireEvent.click(screen.getByRole('button', { name: /More session actions/i }))
    await Promise.resolve()
    const enabledItem = screen.getByRole('menuitem', { name: /Fork Session/i })
    expect((enabledItem as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(enabledItem)
    await Promise.resolve()
    expect(onFork).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
