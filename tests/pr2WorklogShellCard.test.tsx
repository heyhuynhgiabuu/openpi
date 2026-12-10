import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShellToolRow } from '../src/components/conversation/ShellToolRow'
import { summarizeShellCommand } from '../src/components/conversation/toolCardHelpers'
import { formatToolGroupSummary } from '../src/components/conversation/toolGroupSummary'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import { formatSessionTabTitle, sanitizeSessionTitle } from '../src/lib/sessionTitle'
import type { ToolCard } from '../src/types/session'

afterEach(() => cleanup())

function makeCard(overrides: Partial<ToolCard> = {}): ToolCard {
  return {
    toolCallId: 'c1',
    toolName: 'bash',
    args: { command: 'echo ok' },
    output: 'ok\n',
    isError: false,
    streaming: false,
    ...overrides,
  }
}

describe('PR 2: Semantic tool groups, Shell terminal card & title hygiene', () => {
  it('formats semantic tool group summaries for running, completed, and failed sets', () => {
    const cards = [
      makeCard({ toolCallId: '1', toolName: 'read' }),
      makeCard({ toolCallId: '2', toolName: 'bash' }),
      makeCard({ toolCallId: '3', toolName: 'edit' }),
    ]
    expect(formatToolGroupSummary(cards, { hasRunning: false, failedCount: 0 })).toBe(
      'Explored files, ran commands, edited files'
    )
    expect(formatToolGroupSummary(cards, { hasRunning: false, failedCount: 1 })).toBe(
      'Explored files, ran commands, edited files · 1 failed'
    )
    expect(
      formatToolGroupSummary([makeCard({ toolCallId: '1', toolName: 'bash', streaming: true })], {
        hasRunning: true,
        failedCount: 0,
      })
    ).toBe('Running commands…')
    expect(formatToolGroupSummary(cards, { hasRunning: true, failedCount: 0 })).toBe(
      'Working on 3 tools…'
    )
  })

  it('summarizes shell commands by stripping leading cd and marking multiline/long commands condensed', () => {
    const short = summarizeShellCommand('git status')
    expect(short).toEqual({ summary: 'git status', condensed: false })

    const withCd = summarizeShellCommand('cd ~/dev/projects/openpi && npm run lint')
    expect(withCd.summary).toBe('npm run lint')
    expect(withCd.condensed).toBe(true)

    const multiline = summarizeShellCommand('echo line1\necho line2')
    expect(multiline.summary).toBe('echo line1')
    expect(multiline.condensed).toBe(true)
  })

  it('renders ShellToolRow as Ran + expands into Terminal Card with full command, output, and Copy', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const longCmd =
      'cd ~/dev/projects/openpi && git status --short && npm run typecheck && npm run lint'
    render(() => (
      <ShellToolRow
        card={makeCard({ args: { command: longCmd }, output: 'All checks passed\n' })}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    const header = screen.getByRole('button', { name: /Ran/i })
    expect(screen.queryByText('All checks passed')).toBeNull()

    fireEvent.click(header)
    await Promise.resolve()

    expect(screen.getByText(longCmd)).toBeTruthy()
    expect(screen.getByText('All checks passed')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Copy command/i }))
    await Promise.resolve()
    expect(writeText).toHaveBeenCalledWith(longCmd)
  })

  it('allows expanding condensed shell commands even when output is empty', async () => {
    const multilineCmd = 'mkdir -p a/b/c\ntouch a/b/c/file.txt'
    render(() => (
      <ShellToolRow
        card={makeCard({ args: { command: multilineCmd }, output: '' })}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    fireEvent.click(screen.getByRole('button', { name: /Ran/i }))
    await Promise.resolve()
    expect(screen.getByText(/touch a\/b\/c\/file\.txt/)).toBeTruthy()
  })

  it('sanitizes OS temp paths and XML wrappers from session titles while keeping real titles', () => {
    expect(
      sanitizeSessionTitle('/var/folders/7s/97gqyv011yd6jttz50rkr57h0000gn/T/shot.png')
    ).toBeNull()
    expect(
      sanitizeSessionTitle('/private/var/folders/7s/abc/T/shot.png check this layout bug')
    ).toBe('check this layout bug')
    expect(sanitizeSessionTitle('/tmp/screenshot.png')).toBeNull()
    expect(sanitizeSessionTitle('C:\\Users\\admin\\AppData\\Local\\Temp\\shot.png')).toBeNull()
    expect(sanitizeSessionTitle('<workbench_context>foo</workbench_context> Fix src/App.tsx')).toBe(
      'Fix src/App.tsx'
    )
    expect(formatSessionTabTitle('/var/folders/7s/97gq…')).toBe('New session')
    expect(formatSessionTabTitle('Fix src/App.tsx')).toBe('Fix src/App.tsx')
  })
})
