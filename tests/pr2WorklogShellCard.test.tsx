import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { firstUserMessageRaw, type SessionEntry } from '../electron/session/sessionEntries'
import { createScrollController } from '../src/components/conversation/conversationPaneHelpers'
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

  it('sanitizes long (>200 char) leading XML context blocks before truncation', () => {
    const longContext = `<workbench_context>${'x'.repeat(240)}</workbench_context>\nFix the login redirect`
    const entries: SessionEntry[] = [
      {
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: '2026-12-10T00:00:00Z',
        message: { role: 'user', content: [{ type: 'text', text: longContext }] },
      },
    ]
    expect(sanitizeSessionTitle(firstUserMessageRaw(entries))).toBe('Fix the login redirect')
  })

  it('handles rejected clipboard write in ShellToolRow without unhandled rejection', async () => {
    const writeText = vi.fn(async () => {
      throw new Error('clipboard denied')
    })
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    render(() => (
      <ShellToolRow
        card={makeCard({ args: { command: 'echo secret' }, output: 'secret\n' })}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    fireEvent.click(screen.getByRole('button', { name: /Ran/i }))
    await Promise.resolve()

    fireEvent.click(screen.getByRole('button', { name: /Copy command/i }))
    await vi.waitFor(() => {
      expect(screen.getByRole('button', { name: /Copy failed/i })).toBeTruthy()
    })
  })

  it('scroll controller follows bottom on resize, preserves position when scrolled up, and guards smooth scroll', () => {
    vi.useFakeTimers()
    try {
      let atBottom = true
      let showBtn = false
      let metrics = { scrollSize: 1000, scrollOffset: 500, viewportSize: 500 }
      const scrollToBottomIndex = vi.fn()

      const ctrl = createScrollController({
        getMetrics: () => metrics,
        isAtBottom: () => atBottom,
        setIsAtBottom: (v) => {
          atBottom = v
        },
        setShowScrollBtn: (v) => {
          showBtn = v
        },
        scrollToBottomIndex,
        timeoutMs: 600,
      })

      // Growth while at bottom pins back to bottom without flashing scroll button
      metrics = { scrollSize: 1400, scrollOffset: 500, viewportSize: 500 }
      ctrl.handleListResize()
      expect(scrollToBottomIndex).toHaveBeenCalledWith(false)

      // User scrolls up away from bottom -> shows button; resize does NOT hijack scroll
      scrollToBottomIndex.mockClear()
      metrics = { scrollSize: 1400, scrollOffset: 200, viewportSize: 500 }
      ctrl.updateScrollState()
      expect(atBottom).toBe(false)
      expect(showBtn).toBe(true)

      metrics = { scrollSize: 1600, scrollOffset: 200, viewportSize: 500 }
      ctrl.handleListResize()
      expect(scrollToBottomIndex).not.toHaveBeenCalled()
      expect(showBtn).toBe(true)

      // Clicking scroll-to-bottom ignores intermediate frames until scrollEnd / timeout
      ctrl.scrollToBottom()
      expect(scrollToBottomIndex).toHaveBeenCalledWith(true)
      expect(showBtn).toBe(false)
      ctrl.updateScrollState()
      expect(showBtn).toBe(false)

      // Timeout clears guard and re-evaluates metrics
      vi.advanceTimersByTime(600)
      expect(showBtn).toBe(true)

      // Reaching bottom via scrollEnd keeps button hidden
      ctrl.scrollToBottom()
      metrics = { scrollSize: 1600, scrollOffset: 1100, viewportSize: 500 }
      ctrl.handleScrollEnd()
      expect(atBottom).toBe(true)
      expect(showBtn).toBe(false)
      ctrl.cleanup()
    } finally {
      vi.useRealTimers()
    }
  })
})
