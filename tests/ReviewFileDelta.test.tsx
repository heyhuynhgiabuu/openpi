import { cleanup, render } from '@solidjs/testing-library'
import { afterEach, describe, expect, it } from 'vitest'
import { ReviewFileDelta } from '../src/components/review/ReviewFileDelta'

afterEach(() => cleanup())

const text = (el: HTMLElement) => el.textContent?.replace(/\s+/g, ' ').trim() ?? ''

describe('ReviewFileDelta', () => {
  it('shows both sides when both changed', () => {
    const { container } = render(() => <ReviewFileDelta item={{ added: 3, removed: 1 }} />)
    expect(text(container)).toBe('+3 −1')
  })

  it('shows only the side that changed', () => {
    const { container } = render(() => <ReviewFileDelta item={{ added: 4, removed: 0 }} />)
    expect(text(container)).toBe('+4')
  })

  it('hides "+0 −0" when git has no line counts (an untracked file before its diff loads)', () => {
    const { container } = render(() => <ReviewFileDelta item={{ added: 0, removed: 0 }} />)
    expect(container.querySelector('.review-file-delta')).toBeNull()
  })

  it('uses the loaded diff counts for an untracked file', () => {
    const { container } = render(() => (
      <ReviewFileDelta
        item={{ added: 0, removed: 0, gitFile: { status: '?' } }}
        loadedDiff={{ totalAdded: 12, totalRemoved: 0 }}
      />
    ))
    expect(text(container)).toBe('+12')
  })

  it('prefers git counts over the loaded diff when git has them', () => {
    const { container } = render(() => (
      <ReviewFileDelta
        item={{ added: 2, removed: 2 }}
        loadedDiff={{ totalAdded: 9, totalRemoved: 9 }}
      />
    ))
    expect(text(container)).toBe('+2 −2')
  })
  it('ignores the loaded diff for a rename, whose single-path diff counts every line as added', () => {
    const { container } = render(() => (
      <ReviewFileDelta
        item={{ added: 0, removed: 0, gitFile: { status: 'R' } }}
        loadedDiff={{ totalAdded: 4, totalRemoved: 0 }}
      />
    ))
    expect(container.querySelector('.review-file-delta')).toBeNull()
  })
})
