// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { extractCommand } from '../src/components/conversation/toolCardHelpers'
import { formatToolGroupSummary } from '../src/components/conversation/toolGroupSummary'
import { WebToolsSection } from '../src/components/customizations/WebToolsSection'
import type { WebToolsStatus } from '../src/lib/webToolsTypes'
import type { ToolCard } from '../src/types/session'

describe('WebToolsSection & web tool card helpers', () => {
  const getWebToolsStatus = vi.fn<() => Promise<WebToolsStatus>>()
  const saveWebSearchConfig = vi.fn()
  const clearWebSearchConfig = vi.fn()

  afterEach(cleanup)

  beforeEach(() => {
    vi.clearAllMocks()
    getWebToolsStatus.mockResolvedValue({
      fetchEnabled: true,
      search: {
        provider: 'none',
        configured: false,
        hasApiKey: false,
        searxngUrl: null,
        cipherAvailable: true,
      },
    })
    Object.assign(window, {
      openpi: {
        getWebToolsStatus,
        saveWebSearchConfig,
        clearWebSearchConfig,
      },
    })
  })

  it('renders web_fetch active, saves Brave key without echoing plaintext back, and clears', async () => {
    saveWebSearchConfig.mockResolvedValue({
      ok: true,
      status: {
        fetchEnabled: true,
        search: {
          provider: 'brave',
          configured: true,
          hasApiKey: true,
          searxngUrl: null,
          cipherAvailable: true,
        },
      },
    })
    clearWebSearchConfig.mockResolvedValue({
      ok: true,
      status: {
        fetchEnabled: true,
        search: {
          provider: 'none',
          configured: false,
          hasApiKey: false,
          searxngUrl: null,
          cipherAvailable: true,
        },
      },
    })

    render(() => <WebToolsSection />)
    await waitFor(() => expect(getWebToolsStatus).toHaveBeenCalledTimes(1))
    await screen.findByText('Off')
    expect(screen.getByText('web_fetch')).toBeTruthy()
    expect(screen.getByText('Active')).toBeTruthy()
    expect(screen.getByText(/Network Egress rules/i)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()

    const select = screen.getByLabelText('Web search provider') as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'brave' } })
    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy()
    fireEvent.change(select, { target: { value: 'none' } })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull())

    fireEvent.change(select, { target: { value: 'brave' } })
    const keyInput = (await screen.findByLabelText('Web search API key')) as HTMLInputElement
    fireEvent.input(keyInput, { target: { value: 'brave-plaintext-key' } })
    await waitFor(() => expect(keyInput.value).toBe('brave-plaintext-key'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(saveWebSearchConfig).toHaveBeenCalledWith({
        provider: 'brave',
        apiKey: 'brave-plaintext-key',
        keepExistingKey: false,
        searxngUrl: undefined,
      })
    )
    await waitFor(() => expect(keyInput.value).toBe(''))
    expect(screen.getByText('Saved in OS keychain')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(clearWebSearchConfig).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(select.value).toBe('none'))
    expect(screen.getByRole('status').textContent).toBe('Web search credentials cleared.')
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('marks web_fetch disabled without success pill and announces save errors as alert', async () => {
    getWebToolsStatus.mockResolvedValueOnce({
      fetchEnabled: false,
      search: {
        provider: 'none',
        configured: false,
        hasApiKey: false,
        searxngUrl: null,
        cipherAvailable: true,
      },
    })
    saveWebSearchConfig.mockResolvedValueOnce({ ok: false, error: 'Invalid API key.' })

    render(() => <WebToolsSection />)
    await waitFor(() => expect(getWebToolsStatus).toHaveBeenCalledTimes(1))
    const disabledPill = await screen.findByText('Disabled', { selector: '.mcp-pill' })
    expect(disabledPill.classList.contains('mcp-pill-success')).toBe(false)

    const select = screen.getByLabelText('Web search provider') as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'brave' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Invalid API key.')
  })

  it('ignores slow initial getWebToolsStatus resolving after Save completes', async () => {
    let resolveInitial: ((status: WebToolsStatus) => void) | undefined
    const initialPromise = new Promise<WebToolsStatus>((resolve) => {
      resolveInitial = resolve
    })
    getWebToolsStatus.mockImplementationOnce(() => initialPromise)
    saveWebSearchConfig.mockResolvedValue({
      ok: true,
      status: {
        fetchEnabled: true,
        search: {
          provider: 'brave',
          configured: true,
          hasApiKey: true,
          searxngUrl: null,
          cipherAvailable: true,
        },
      },
    })

    render(() => <WebToolsSection />)
    const select = screen.getByLabelText('Web search provider') as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'brave' } })
    const keyInput = (await screen.findByLabelText('Web search API key')) as HTMLInputElement
    fireEvent.input(keyInput, { target: { value: 'brave-fast-save' } })
    await waitFor(() => expect(keyInput.value).toBe('brave-fast-save'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await screen.findByText('Saved in OS keychain')
    resolveInitial?.({
      fetchEnabled: true,
      search: {
        provider: 'none',
        configured: false,
        hasApiKey: false,
        searxngUrl: null,
        cipherAvailable: true,
      },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(select.value).toBe('brave')
    expect(screen.getByText('Saved in OS keychain')).toBeTruthy()
  })

  it('formats web_fetch and web_search command labels and tool group summary', () => {
    const fetchCard: ToolCard = {
      toolCallId: '1',
      toolName: 'web_fetch',
      args: { url: 'https://docs.example.com/api' },
      output: '',
      streaming: false,
      isError: false,
    }
    const searchCard: ToolCard = {
      toolCallId: '2',
      toolName: 'web_search',
      args: { query: 'solidjs 2 release' },
      output: '',
      streaming: false,
      isError: false,
    }
    expect(extractCommand(fetchCard)).toBe('https://docs.example.com/api')
    expect(extractCommand(searchCard)).toBe('solidjs 2 release')
    expect(
      formatToolGroupSummary([fetchCard, searchCard], { hasRunning: false, failedCount: 0 })
    ).toBe('Searched the web')
    expect(
      formatToolGroupSummary([{ ...fetchCard, streaming: true }], {
        hasRunning: true,
        failedCount: 0,
      })
    ).toBe('Searching the web…')
  })
})
