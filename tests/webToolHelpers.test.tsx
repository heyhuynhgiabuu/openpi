// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSignal } from 'solid-js'
import { wrapUntrustedWebContent } from '../electron/services/webHtml'
import { GenericToolRow } from '../src/components/conversation/GenericToolRow'
import { SearchToolRow } from '../src/components/conversation/SearchToolRow'
import { ToolCopyButton } from '../src/components/conversation/ToolCopyButton'
import { TurnWorklog } from '../src/components/conversation/TurnWorklog'
import { WebToolRow } from '../src/components/conversation/WebToolRow'
import {
  extractErrorHint,
  formatWebUrl,
  parseWebSearchOutput,
  stripUntrustedWebWrapper,
} from '../src/components/conversation/webToolHelpers'
import { deriveWorklogFocus } from '../src/components/conversation/worklogFocus'
import { summarizeTurnWorklog } from '../src/components/conversation/worklogSummary'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { ToolCard } from '../src/types/session'

afterEach(() => cleanup())

function makeCard(overrides: Partial<ToolCard> = {}): ToolCard {
  return {
    toolCallId: 'c1',
    toolName: 'edit',
    args: { path: 'src/a.ts' },
    output: '',
    isError: false,
    streaming: false,
    ...overrides,
  }
}

describe('webToolHelpers boundaries & worklog edge cases', () => {
  it('matches webHttp.ts exceeded wording without hijacking HTTP/timeout/quota errors', () => {
    expect(extractErrorHint('Response exceeded 1048576 wire bytes')).toBe('> 1 MB limit')
    expect(extractErrorHint('Response exceeded 5242880 decoded bytes')).toBe('Too large')
    expect(extractErrorHint('Web search returned HTTP 429: rate limit exceeded')).toBe('HTTP 429')
    expect(extractErrorHint('Request exceeded timeout of 15000ms')).toBe('Timed out')
    expect(extractErrorHint('Quota exceeded')).toBe('Quota exceeded')
    expect(
      extractErrorHint(
        'Unsupported binary or non-text content-type "application/pdf" (1048576 bytes, HTTP 200).'
      )
    ).not.toBe('> 1 MB limit')
  })

  it('preserves non-default ports and query slashes while redacting credentials (including @) and clipping invalid focus hosts', () => {
    expect(formatWebUrl('http://127.0.0.1:8080/api/').display).toBe('127.0.0.1:8080/api')
    expect(formatWebUrl('https://example.com/login?next=/foo/').display).toBe(
      'example.com/login?next=/foo/'
    )
    const cred = formatWebUrl('https://user:p@ss@bun.com/private')
    expect(cred.safeHref).toBeNull()
    expect(cred.display).toBe('https://bun.com/private')
    expect(cred.host).toBe('https://bun.com/private')
    expect(cred.fullUrl).toBe('https://bun.com/private')
    const backslashCred = formatWebUrl('https://user:pass@evil.com\\@good.com')
    expect(backslashCred.safeHref).toBeNull()
    expect(backslashCred.display).toContain('evil.com')
    expect(backslashCred.display).not.toContain('pass')

    const longInvalid = `not-a-url-${'x'.repeat(60)}`
    const focus = deriveWorklogFocus([
      {
        id: 'r1',
        kind: 'rail',
        cards: [makeCard({ toolName: 'web_fetch', args: { url: longInvalid }, streaming: true })],
      },
    ])
    expect(focus.length).toBeLessThanOrEqual('Fetching '.length + 36)
    expect(
      deriveWorklogFocus([
        {
          id: 'r2',
          kind: 'rail',
          cards: [makeCard({ toolName: 'ls', args: { path: '   ' }, streaming: true })],
        },
      ])
    ).toBe('Listing files')
  })

  it('requires header before unwrapping, unescapes closing tags, handles truncation, and rejects unsafe search URLs', () => {
    const spoofed =
      '<untrusted_web_content url="https://x.test" content_type="text/html" truncated="true">\nbody\n</untrusted_web_content>'
    expect(stripUntrustedWebWrapper(spoofed)).toEqual({ body: spoofed, isExternal: false })

    const wrapped = wrapUntrustedWebContent(
      { url: 'https://bun.com/a', contentType: 'text/html', truncated: true },
      'before </untrusted_web_content> after'
    )
    const unwrapped = stripUntrustedWebWrapper(wrapped)
    expect(unwrapped.isExternal).toBe(true)
    expect(unwrapped.truncated).toBe(true)
    expect(unwrapped.body).toBe('before </untrusted_web_content> after')

    const noResults = wrapUntrustedWebContent(
      { url: 'brave://api.search.brave.com', contentType: 'application/json' },
      'No results found.'
    )
    expect(parseWebSearchOutput(noResults).noResults).toBe(true)

    const unsafeLink = wrapUntrustedWebContent(
      { url: 'brave://api.search.brave.com', contentType: 'application/json' },
      '1. Bad\njavascript:alert(1)\nNope'
    )
    expect(parseWebSearchOutput(unsafeLink).results).toHaveLength(0)
  })

  it('deduplicates normalized edit paths in summarizeTurnWorklog', () => {
    expect(
      summarizeTurnWorklog(
        [
          {
            id: 'r1',
            kind: 'rail',
            cards: [
              makeCard({ toolCallId: 'e1', args: { path: '././src/a.ts' } }),
              makeCard({ toolCallId: 'e2', args: { path: 'src\\a.ts' } }),
              makeCard({ toolCallId: 'e3', args: { path: '   ' } }),
            ],
          },
        ],
        { durationMs: 0 }
      )
    ).toBe('Edited 1 file')
  })

  it('switches GenericToolRow copy button label and payload when toggling between Error output and Input args', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    render(() => (
      <GenericToolRow
        card={makeCard({
          toolName: 'codemode',
          args: { code: 'return 1' },
          output: 'Error: boom',
          isError: true,
        })}
      />
    ))

    fireEvent.click(screen.getByRole('button', { name: /Codemode/i }))
    await Promise.resolve()
    fireEvent.click(screen.getByRole('button', { name: /Copy error/i }))
    await Promise.resolve()
    expect(writeText).toHaveBeenLastCalledWith('boom')

    fireEvent.click(screen.getByRole('button', { name: /^Input$/i }))
    await Promise.resolve()
    expect(screen.queryByRole('button', { name: /Copy error/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Copy$/i }))
    await Promise.resolve()
    expect(writeText).toHaveBeenLastCalledWith(JSON.stringify({ code: 'return 1' }, null, 2))
  })

  it('guards ToolCopyButton against stale async completions across text changes, rapid clicks, and unmount', async () => {
    const pending: Array<{ resolve: () => void; reject: (err: Error) => void }> = []
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          pending.push({ resolve, reject })
        })
    )
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const [text, setText] = createSignal('first')
    const { unmount } = render(() => <ToolCopyButton text={text()} label="Copy" />)

    // Rapid out-of-order clicks: second succeeds, stale first rejection must not overwrite it.
    fireEvent.click(screen.getByRole('button', { name: /^Copy$/i }))
    fireEvent.click(screen.getByRole('button', { name: /^Copy$/i }))
    pending[1]?.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(screen.getByRole('button', { name: /Copied/i })).toBeTruthy()
    pending[0]?.reject(new Error('stale failure'))
    await Promise.resolve()
    await Promise.resolve()
    expect(screen.getByRole('button', { name: /Copied/i })).toBeTruthy()

    // Changing text resets state immediately and invalidates in-flight copy promises.
    setText('second')
    await Promise.resolve()
    expect(screen.getByRole('button', { name: /^Copy$/i })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Copy$/i }))
    setText('third')
    await Promise.resolve()
    pending[2]?.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(screen.getByRole('button', { name: /^Copy$/i })).toBeTruthy()

    // Unmounting while pending must not leave a late timer or throw.
    fireEvent.click(screen.getByRole('button', { name: /^Copy$/i }))
    unmount()
    pending[3]?.resolve()
    await Promise.resolve()
  })

  it('keeps partial output expandable while streaming and avoids running historical background task receipts', async () => {
    const { container, unmount } = render(() => (
      <>
        <GenericToolRow
          card={makeCard({
            toolCallId: 'g-live',
            toolName: 'codemode',
            args: { code: 'run()' },
            output: 'step 1 complete',
            streaming: true,
          })}
        />
        <GenericToolRow
          card={makeCard({
            toolCallId: 'g-empty',
            toolName: 'mcp__devin__ask',
            args: { q: 'hi' },
            output: '',
            streaming: true,
          })}
        />
        <SearchToolRow
          card={makeCard({
            toolCallId: 's-live',
            toolName: 'grep',
            args: { pattern: 'foo' },
            output: 'src/a.ts:1:foo',
            streaming: true,
          })}
        />
        <WebToolRow
          card={makeCard({
            toolCallId: 'w-live',
            toolName: 'web_fetch',
            args: { url: 'https://bun.com/blog' },
            output: 'partial page text',
            streaming: true,
          })}
        />
      </>
    ))
    fireEvent.click(screen.getByRole('button', { name: /Codemode/i }))
    fireEvent.click(screen.getByRole('button', { name: /Searching/i }))
    fireEvent.click(screen.getByRole('button', { name: /Fetching/i }))
    await Promise.resolve()
    expect(screen.getByText('step 1 complete')).toBeTruthy()
    expect(screen.getByText('src/a.ts:1:foo')).toBeTruthy()
    expect(screen.getByText('partial page text')).toBeTruthy()
    expect(
      screen.getByRole('button', { name: /MCP · devin/i }).getAttribute('aria-expanded')
    ).toBeNull()
    expect(container.querySelectorAll('.tool-detail-pre')).toHaveLength(3)
    unmount()

    const hist = render(() => (
      <TurnWorklog
        segments={[
          {
            id: 'r1',
            kind: 'rail',
            cards: [
              makeCard({
                toolCallId: 't-hist',
                toolName: 'task',
                args: {
                  agent_type: 'scout',
                  description: 'Background audit',
                  run_in_background: true,
                },
                details: { task_id: 'm1abc-x1y2', agent_type: 'scout', background: true },
                output: 'Started in background',
                isError: false,
                streaming: false,
              }),
            ],
          },
        ]}
        hasFinalText={true}
        durationMs={5_000}
        agentStreaming={false}
        resolveTaskStatus={() => null}
        shouldShimmerTool={() => false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    const toggle = hist.container.querySelector('.turn-worklog-toggle')
    expect(toggle?.textContent).toBe('Ran 1 subagent · 5s')
    expect(hist.container.querySelector('.is-streaming-viewport')).toBeNull()
  })
})
