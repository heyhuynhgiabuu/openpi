import { fireEvent, render, screen } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearToken, decodeModelKey, encodeModelKey, storeToken } from '../pwa/api'
import { ModelSwitcher } from '../pwa/ModelSwitcher'
import { NewSessionForm } from '../pwa/NewSessionForm'
import { RemoteComposer } from '../pwa/RemoteComposer'

afterEach(() => {
  clearToken()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('PWA multi-session switching regressions', () => {
  it('keeps the active second catalog model selected after async models load', async () => {
    storeToken('daemon-token')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/models') {
          return jsonResponse({
            models: [
              {
                id: 'gpt-4o',
                name: 'GPT-4o',
                provider: 'openai',
                reasoning: false,
                contextWindow: 128_000,
              },
              {
                id: 'claude-sonnet-4',
                name: 'Claude Sonnet 4',
                provider: 'anthropic',
                reasoning: true,
                contextWindow: 200_000,
              },
            ],
          })
        }
        return jsonResponse({})
      })
    )

    const { unmount } = render(() => (
      <ModelSwitcher
        conversationId={3}
        currentModel={{ provider: 'anthropic', modelId: 'claude-sonnet-4' }}
        onUnauthenticated={vi.fn()}
      />
    ))
    try {
      const select = (await screen.findByLabelText('Conversation model')) as HTMLSelectElement
      await vi.waitFor(() => expect(select.textContent).toContain('GPT-4o'))
      flush()
      expect(select.value).toBe(encodeModelKey('anthropic', 'claude-sonnet-4'))
    } finally {
      unmount()
    }
  })

  it('does not keep session #2 disabled or leak session #1 errors on mid-flight switch', async () => {
    storeToken('daemon-token')
    let rejectFirst: (err: Error) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/conversations/1/prompt') {
          return new Promise<Response>((_resolve, reject) => {
            rejectFirst = reject
          })
        }
        return jsonResponse({ ok: true })
      })
    )

    const [convId, setConvId] = createSignal<number | null>(1)
    const { unmount } = render(() => (
      <RemoteComposer
        controlEnabled={true}
        hasActiveSession={false}
        multiSession={true}
        selectedConversationId={convId()}
        onUnauthenticated={vi.fn()}
      />
    ))
    try {
      flush()
      const input1 = screen.getByPlaceholderText(
        'Send prompt to session #1…'
      ) as HTMLTextAreaElement
      fireEvent.input(input1, { target: { value: 'hello from 1' } })
      flush()
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      flush()
      expect(input1.disabled).toBe(true)

      setConvId(2)
      flush()
      const input2 = screen.getByPlaceholderText(
        'Send prompt to session #2…'
      ) as HTMLTextAreaElement
      expect(input2.disabled).toBe(false)

      rejectFirst(new Error('conv 1 exploded'))
      await new Promise((resolve) => setTimeout(resolve, 0))
      flush()
      expect(screen.queryByText('conv 1 exploded')).toBeNull()
      expect(input2.value).toBe('hello from 1')
    } finally {
      unmount()
    }
  })

  it('rejects malformed or multi-separator model keys', () => {
    expect(decodeModelKey(encodeModelKey('openrouter', 'anthropic/claude-sonnet-4'))).toEqual({
      provider: 'openrouter',
      modelId: 'anthropic/claude-sonnet-4',
    })
    expect(decodeModelKey('a\u0000b\u0000c')).toBeNull()
    expect(decodeModelKey(encodeModelKey('a\u0000x', 'b'))).toBeNull()
  })

  it('ignores late NewSessionForm creation success after unmount', async () => {
    storeToken('daemon-token')
    let createStarted = false
    let resolveCreate: (res: Response) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === '/api/workspaces') {
          return jsonResponse({
            workspaces: [
              { path: '/srv/repo', displayName: 'repo', lastOpenedAt: null, sessionCount: 0 },
            ],
          })
        }
        if (url === '/api/models') return jsonResponse({ models: [] })
        if (url === '/api/conversations') {
          createStarted = true
          return new Promise<Response>((resolve) => {
            resolveCreate = resolve
          })
        }
        return jsonResponse({})
      })
    )

    const onCreated = vi.fn()
    const { unmount } = render(() => (
      <NewSessionForm onCreated={onCreated} onUnauthenticated={vi.fn()} />
    ))
    const button = await screen.findByRole('button', { name: '+ New session' })
    fireEvent.click(button)
    await vi.waitFor(() => expect(createStarted).toBe(true))
    unmount()
    const response = jsonResponse({
      conversationId: 88,
      sessionPath: 'durable://88',
      cwd: '/srv/repo',
      model: { provider: 'anthropic', modelId: 'claude-sonnet-4' },
      thinkingLevel: 'off',
    })
    const jsonSpy = vi.spyOn(response, 'json')
    resolveCreate(response)
    await vi.waitFor(() => expect(jsonSpy).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    flush()
    expect(onCreated).not.toHaveBeenCalled()
  })
})
