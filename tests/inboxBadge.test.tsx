import { fireEvent, render } from '@solidjs/testing-library'
import { describe, expect, it, vi } from 'vitest'
import { InboxBadgeButton } from '../src/components/InboxBadgeButton'

describe('InboxBadgeButton', () => {
  it('hides the badge at 0 notable entries', () => {
    const { container } = render(() => <InboxBadgeButton count={0} onClick={() => undefined} />)
    expect(container.querySelector('.inbox-badge-count')).toBeNull()
    expect(container.querySelector('.inbox-badge-btn')).toBeTruthy()
  })

  it('shows the notable count when > 0', () => {
    const { container } = render(() => <InboxBadgeButton count={3} onClick={() => undefined} />)
    expect(container.querySelector('.inbox-badge-count')?.textContent).toBe('3')
  })

  it('caps display at 99+', () => {
    const { container } = render(() => <InboxBadgeButton count={120} onClick={() => undefined} />)
    expect(container.querySelector('.inbox-badge-count')?.textContent).toBe('99+')
  })

  it('click fires onClick (opens the homescreen)', () => {
    const onClick = vi.fn()
    const { container } = render(() => <InboxBadgeButton count={2} onClick={onClick} />)
    const btn = container.querySelector('.inbox-badge-btn')
    if (!btn) throw new Error('inbox badge button not rendered')
    fireEvent.click(btn)
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})
