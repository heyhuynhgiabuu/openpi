import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OverviewCard } from '../src/components/workbench/OverviewCard'
import type { Message, ToolCard } from '../src/types/session'

function makeToolCard(toolName: string, path: string): ToolCard {
  return {
    toolCallId: `c-${toolName}-${path}`,
    toolName,
    output: '',
    isError: false,
    args: { path },
    streaming: false,
  }
}

describe('OverviewCard session sections', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
  })

  it('hides empty session sections on a fresh session', () => {
    const { queryByLabelText } = render(() => (
      <OverviewCard
        changeCount={0}
        reviewChangeCount={0}
        subagents={[]}
        messages={[]}
        cwd="/repo"
        onOpenReview={vi.fn()}
        onOpenFiles={vi.fn()}
        onOpenChanges={vi.fn()}
        onOpenHistory={vi.fn()}
        onOpenFileSearch={vi.fn()}
        onOpenSubagent={vi.fn()}
      />
    ))

    expect(queryByLabelText('Artifacts')).toBeNull()
    expect(queryByLabelText('Modified Files')).toBeNull()
    expect(queryByLabelText('Uploads')).toBeNull()
    expect(queryByLabelText('Skills Used')).toBeNull()
    expect(queryByLabelText('Links')).toBeNull()
    expect(queryByLabelText('Subagents')).not.toBeNull()
  })

  it('renders populated sections, supports pagination, file/link clicks, and Customize Sections toggles', () => {
    const onOpenFile = vi.fn()
    const onOpenExternal = vi.fn()
    const messages: Message[] = [
      {
        id: 'u1',
        role: 'user',
        text: [
          '<skill name="pi-laws" location="/Users/dev/.agents/skills/pi-laws/SKILL.md">body</skill>',
          '<file path="README.md">hi</file>',
          'Check https://pi.dev/docs',
        ].join('\n'),
        toolCards: [],
        timestamp: 1,
      },
      {
        id: 'a1',
        role: 'assistant',
        text: 'Updated files',
        toolCards: [
          makeToolCard('write', 'demo.html'),
          makeToolCard('edit', 'src/a.ts'),
          makeToolCard('edit', 'src/b.ts'),
          makeToolCard('edit', 'src/c.ts'),
          makeToolCard('edit', 'src/d.ts'),
          makeToolCard('edit', 'src/e.ts'),
          makeToolCard('write', '/tmp/external.md'),
        ],
        timestamp: 2,
      },
    ]

    const { getByLabelText, getByText, queryByText, queryByLabelText } = render(() => (
      <OverviewCard
        changeCount={0}
        reviewChangeCount={0}
        subagents={[]}
        messages={messages}
        cwd="/repo"
        onOpenReview={vi.fn()}
        onOpenFiles={vi.fn()}
        onOpenChanges={vi.fn()}
        onOpenHistory={vi.fn()}
        onOpenFileSearch={vi.fn()}
        onOpenSubagent={vi.fn()}
        onOpenFile={onOpenFile}
        onOpenExternal={onOpenExternal}
      />
    ))

    // Artifacts: demo.html is clickable, /tmp/external.md is static non-button
    const artifactsSection = getByLabelText('Artifacts')
    const demoBtn = artifactsSection.querySelector('button[title="demo.html"]')
    if (!demoBtn) throw new Error('Expected demo.html button in Artifacts')
    fireEvent.click(demoBtn)
    expect(onOpenFile).toHaveBeenCalledWith('demo.html')
    expect(artifactsSection.querySelector('button[title="/tmp/external.md"]')).toBeNull()
    expect(artifactsSection.textContent).toContain('external.md')

    // Modified Files pagination (7 items -> 4 shown initially, See all expands)
    const modifiedSection = getByLabelText('Modified Files')
    expect(modifiedSection.querySelectorAll('.rp-overview-entry').length).toBe(4)
    const seeAll = modifiedSection.querySelector('.rp-overview-show-more')
    if (!seeAll) throw new Error('Expected See all button')
    fireEvent.click(seeAll)
    flush()
    expect(modifiedSection.querySelectorAll('.rp-overview-entry').length).toBe(7)
    expect(seeAll.textContent).toBe('Show fewer')

    // Uploads & Skills Used & Links
    fireEvent.click(getByText('README.md'))
    expect(onOpenFile).toHaveBeenCalledWith('README.md')
    expect(getByLabelText('Skills Used').textContent).toContain('pi-laws')
    fireEvent.click(getByText('pi.dev/docs'))
    expect(onOpenExternal).toHaveBeenCalledWith('https://pi.dev/docs')

    // Customize Sections hides Links when unchecked
    fireEvent.click(getByLabelText('Customize Overview sections'))
    flush()
    const linksToggle = getByText('Links', { selector: '.overview-customize-item span' })
    fireEvent.click(linksToggle)
    flush()
    expect(queryByLabelText('Links')).toBeNull()
    expect(queryByText('pi.dev/docs')).toBeNull()
  })
})
