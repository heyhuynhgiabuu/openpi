import { describe, expect, it } from 'vitest'
import type { OpenPiSubagentNode } from '../src/lib/ipc'
import {
  activeIndexAfterClose,
  diffPreviewPath,
  isDiffPreviewTab,
  isNewPreviewTab,
  isSideQuestionTab,
  isSpecialPreviewTab,
  isSubagentPreviewTab,
  makeDiffPreviewTab,
  makeNewPreviewTab,
  makeSideQuestionTab,
  makeSubagentPreviewTab,
  parseSubagentPreviewTab,
  previewTabLabel,
} from '../src/lib/previewTabs'

/**
 * The review surface is a preview tab like any other, but it has no file behind
 * it, so its tab id is a scheme of its own and it renders as "Review".
 */
describe('diff preview tab', () => {
  it('identifies its own tab', () => {
    expect(isDiffPreviewTab(makeDiffPreviewTab())).toBe(true)
  })

  it('keeps the scheme other modules compare against', () => {
    // The tab id crosses component boundaries, so the literal is part of the
    // contract: renaming it silently breaks every comparison.
    expect(makeDiffPreviewTab()).toBe('openpi-diff://review')
  })

  it('does not claim a file path or an empty tab', () => {
    expect(isDiffPreviewTab('src/App.tsx')).toBe(false)
    expect(isDiffPreviewTab(undefined)).toBe(false)
    expect(isDiffPreviewTab('')).toBe(false)
    // Only the exact scheme counts.
    expect(isDiffPreviewTab('openpi-diff://review/other')).toBe(false)
  })

  it('labels the review tab and passes other tabs through', () => {
    expect(diffPreviewPath(makeDiffPreviewTab())).toBe('Review')
    expect(diffPreviewPath('src/App.tsx')).toBe('src/App.tsx')
  })
})

describe('special preview tabs (new tab & subagent inspector)', () => {
  it('identifies new tab and subagent tabs and parses valid positive IDs', () => {
    const newTab = makeNewPreviewTab()
    const btwTab = makeSideQuestionTab()
    const subTab = makeSubagentPreviewTab(42)

    expect(isNewPreviewTab(newTab)).toBe(true)
    expect(isSideQuestionTab(btwTab)).toBe(true)
    expect(isSubagentPreviewTab(subTab)).toBe(true)
    expect(parseSubagentPreviewTab(subTab)).toBe(42)
    expect(parseSubagentPreviewTab('openpi-subagent://0')).toBeNull()
    expect(parseSubagentPreviewTab('openpi-subagent://abc')).toBeNull()
    expect(isSpecialPreviewTab(newTab)).toBe(true)
    expect(isSpecialPreviewTab(btwTab)).toBe(true)
    expect(isSpecialPreviewTab(subTab)).toBe(true)
    expect(isSpecialPreviewTab(makeDiffPreviewTab())).toBe(true)
    expect(isSpecialPreviewTab('src/App.tsx')).toBe(false)
  })

  it('resolves human-readable tab labels including subagent names', () => {
    const subagents: OpenPiSubagentNode[] = [
      {
        taskId: 1,
        kind: 'openpi.subagent.run',
        conversationId: 10,
        childConversationIds: [42],
        status: 'running',
        background: true,
        abortRequested: false,
        name: 'ADE Architecture Advisor',
      },
    ]

    expect(previewTabLabel(makeDiffPreviewTab(), subagents)).toBe('Review')
    expect(previewTabLabel(makeNewPreviewTab(), subagents)).toBe('New Tab')
    expect(previewTabLabel(makeSideQuestionTab(), subagents)).toBe('Side Question')
    expect(previewTabLabel(makeSubagentPreviewTab(42), subagents)).toBe('ADE Architecture Advisor')
    expect(previewTabLabel(makeSubagentPreviewTab(99), subagents)).toBe('Subagent #99')
    expect(previewTabLabel('src/components/App.tsx', subagents)).toBe('App.tsx')
  })
})

describe('activeIndexAfterClose', () => {
  const tabs = ['a', 'b', 'c', 'd']
  const without = (...closed: string[]) => tabs.filter((tab) => !closed.includes(tab))

  it('keeps the active tab when a tab before it closes', () => {
    expect(activeIndexAfterClose(tabs, 1, without('a'))).toBe(0) // still 'b'
    expect(activeIndexAfterClose(tabs, 3, without('a', 'b'))).toBe(1) // still 'd'
  })

  it('keeps the active tab when a tab after it closes', () => {
    expect(activeIndexAfterClose(tabs, 1, without('c'))).toBe(1)
  })

  it('moves to the next surviving tab when the active tab closes', () => {
    expect(activeIndexAfterClose(tabs, 1, without('b'))).toBe(1) // 'c'
    expect(activeIndexAfterClose(tabs, 1, without('a', 'b', 'c'))).toBe(0) // 'd'
  })

  it('falls back to the last tab when nothing follows the closed active tab', () => {
    expect(activeIndexAfterClose(tabs, 3, without('d'))).toBe(2)
    expect(activeIndexAfterClose(tabs, 2, without('c', 'd'))).toBe(1)
  })

  it('returns 0 when no tabs remain or the index was out of range', () => {
    expect(activeIndexAfterClose(tabs, 0, [])).toBe(0)
    expect(activeIndexAfterClose(tabs, 9, without('a'))).toBe(2)
  })
})
