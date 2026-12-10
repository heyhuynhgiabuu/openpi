import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueueList } from '../src/components/composer/QueueList'
import { TopBarMoreMenu } from '../src/components/TopBarMoreMenu'

afterEach(() => cleanup())

describe('PR B2: TopBarMoreMenu & QueueList', () => {
  it('opens TopBarMoreMenu, dispatches Rename/Pin/Archive/Copy, and closes on Escape', async () => {
    const onRename = vi.fn()
    const onTogglePin = vi.fn()
    const onArchive = vi.fn()
    const onNewSession = vi.fn()
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    render(() => (
      <TopBarMoreMenu
        sessionName="Resolving PR B2"
        sessionPath="/tmp/sessions/sess-42.jsonl"
        workspacePath="/Users/dev/openpi"
        isPinned={false}
        onRename={onRename}
        onTogglePin={onTogglePin}
        onArchive={onArchive}
        onNewSession={onNewSession}
      />
    ))

    const trigger = screen.getByRole('button', { name: /More session actions/i })
    fireEvent.click(trigger)
    await Promise.resolve()
    expect(screen.getByRole('menu')).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: /^Rename$/i }))
    await Promise.resolve()
    expect(onRename).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.click(trigger)
    await Promise.resolve()
    fireEvent.click(screen.getByRole('menuitem', { name: /^Pin$/i }))
    await Promise.resolve()
    expect(onTogglePin).toHaveBeenCalledTimes(1)

    fireEvent.click(trigger)
    await Promise.resolve()
    fireEvent.click(screen.getByRole('menuitem', { name: /^Archive$/i }))
    await Promise.resolve()
    expect(onArchive).toHaveBeenCalledTimes(1)

    fireEvent.click(trigger)
    await Promise.resolve()
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy Workspace Path/i }))
    await Promise.resolve()
    expect(writeText).toHaveBeenCalledWith('/Users/dev/openpi')

    fireEvent.click(trigger)
    await Promise.resolve()
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await Promise.resolve()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('renders QueueList with count, subtitle, and collapsible body', async () => {
    render(() => <QueueList steeringQueue={[]} followUpQueue={['Follow up after tests finish']} />)

    expect(screen.getByText('Queued Messages')).toBeTruthy()
    expect(screen.getByText('Sends after agent finishes working')).toBeTruthy()
    expect(screen.getByText('Follow up after tests finish')).toBeTruthy()

    const header = screen.getByRole('button', { name: /Queued Messages/i })
    expect(header.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(header)
    await Promise.resolve()
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Follow up after tests finish')).toBeNull()
  })
})
