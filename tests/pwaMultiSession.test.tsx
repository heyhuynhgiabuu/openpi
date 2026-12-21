import { fireEvent, render, screen } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearToken, encodeModelKey, storeToken } from '../pwa/api'
import { LiveView } from '../pwa/LiveView'
import { ModelSwitcher } from '../pwa/ModelSwitcher'
import { NewSessionForm } from '../pwa/NewSessionForm'

const SLASH_MODEL = {
  id: 'anthropic/claude-sonnet-4',
  name: 'Claude Sonnet 4',
  provider: 'openrouter',
  reasoning: true,
  contextWindow: 200_000,
}

afterEach(() => {
  clearToken()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function pendingSse(signal: AbortSignal | null | undefined, onAbort: () => void = () => {}) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal?.addEventListener('abort', () => {
        onAbort()
        try {
          controller.close()
        } catch {
          // Already closed.
        }
      })
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

describe('PWA multi-session daemon mode', () => {
  it('switches LiveView SSE stream on selectedConversationId change and stops on 404', async () => {
    storeToken('daemon-token')
    const urls: string[] = []
    let abortedFirst = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        urls.push(url)
        if (url === '/api/conversations/1/events') {
          return pendingSse(init?.signal, () => {
            abortedFirst = true
          })
        }
        if (url === '/api/conversations/2/events') return pendingSse(init?.signal)
        if (url === '/api/conversations/99/events') {
          return jsonResponse({ error: 'not_found' }, 404)
        }
        return jsonResponse({ models: [] })
      })
    )
    const [selectedId, setSelectedId] = createSignal<number | null>(1)
    const { unmount } = render(() => (
      <LiveView
        controlEnabled={false}
        hasActiveSession={false}
        multiSession={true}
        selectedConversationId={selectedId()}
        browserAvailable={false}
        onUnauthenticated={vi.fn()}
      />
    ))
    try {
      flush()
      await vi.waitFor(() => expect(urls).toContain('/api/conversations/1/events'))
      expect(screen.getByText('Headless · browser tool unavailable')).toBeTruthy()
      setSelectedId(2)
      flush()
      await vi.waitFor(() => {
        expect(abortedFirst).toBe(true)
        expect(urls).toContain('/api/conversations/2/events')
      })
      setSelectedId(99)
      flush()
      await vi.waitFor(() => {
        expect(screen.getByText('This session is no longer available.')).toBeTruthy()
      })
      expect(urls.filter((u) => u === '/api/conversations/99/events')).toHaveLength(1)
    } finally {
      unmount()
    }
  })

  it('keeps desktop /api/events stream and exact placeholder when multiSession is omitted', async () => {
    storeToken('desktop-token')
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        urls.push(String(input))
        return pendingSse(init?.signal)
      })
    )
    const { unmount } = render(() => (
      <LiveView controlEnabled={true} hasActiveSession={true} onUnauthenticated={vi.fn()} />
    ))
    try {
      flush()
      await vi.waitFor(() => expect(urls).toContain('/api/events'))
      expect(screen.getByPlaceholderText('Send prompt to active desktop session…')).toBeTruthy()
    } finally {
      unmount()
    }
  })

  it('enables daemon RemoteComposer with hasActiveSession false and sends requestId', async () => {
    storeToken('daemon-token')
    const calls: Array<{ url: string; body: string }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/conversations/7/events') return pendingSse(init?.signal)
        if (url === '/api/models') return jsonResponse({ models: [] })
        if (url === '/api/conversations/7/prompt') {
          calls.push({ url, body: typeof init?.body === 'string' ? init.body : '' })
          return jsonResponse({ ok: true })
        }
        return jsonResponse({})
      })
    )
    const { unmount } = render(() => (
      <LiveView
        controlEnabled={true}
        hasActiveSession={false}
        multiSession={true}
        selectedConversationId={7}
        onUnauthenticated={vi.fn()}
      />
    ))
    try {
      flush()
      fireEvent.input(screen.getByPlaceholderText('Send prompt to session #7…'), {
        target: { value: 'run checks' },
      })
      flush()
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      expect(calls[0].url).toBe('/api/conversations/7/prompt')
      const parsed = JSON.parse(calls[0].body) as { text?: string; requestId?: string }
      expect(parsed.text).toBe('run checks')
      expect((parsed.requestId ?? '').length).toBeGreaterThan(0)
    } finally {
      unmount()
    }
  })

  it('opens zero SSE streams when no session is selected and shows --control-enabled hint', () => {
    storeToken('daemon-token')
    const fetchSpy = vi.fn(async () => jsonResponse({}))
    vi.stubGlobal('fetch', fetchSpy)
    const onOpenSessions = vi.fn()
    const empty = render(() => (
      <LiveView
        controlEnabled={false}
        hasActiveSession={false}
        multiSession={true}
        selectedConversationId={null}
        onOpenSessions={onOpenSessions}
        onUnauthenticated={vi.fn()}
      />
    ))
    try {
      flush()
      expect(fetchSpy).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Open Sessions' }))
      expect(onOpenSessions).toHaveBeenCalledTimes(1)
    } finally {
      empty.unmount()
    }

    const disabled = render(() => (
      <LiveView
        controlEnabled={false}
        hasActiveSession={false}
        multiSession={true}
        selectedConversationId={3}
        onUnauthenticated={vi.fn()}
      />
    ))
    try {
      flush()
      expect(screen.getByText(/--control-enabled/)).toBeTruthy()
    } finally {
      disabled.unmount()
    }
  })

  it('creates a conversation from NewSessionForm with a slash-containing model id', async () => {
    storeToken('daemon-token')
    const bodies: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/workspaces') {
          return jsonResponse({
            workspaces: [
              { path: '/srv/repo', displayName: 'repo', lastOpenedAt: null, sessionCount: 0 },
            ],
          })
        }
        if (url === '/api/models') return jsonResponse({ models: [SLASH_MODEL] })
        if (url === '/api/conversations') {
          bodies.push(typeof init?.body === 'string' ? init.body : '')
          return jsonResponse({
            conversationId: 12,
            sessionPath: 'durable://12',
            cwd: '/srv/repo',
            model: { provider: SLASH_MODEL.provider, modelId: SLASH_MODEL.id },
            thinkingLevel: 'off',
          })
        }
        return jsonResponse({})
      })
    )
    const onCreated = vi.fn()
    const { unmount } = render(() => (
      <NewSessionForm onCreated={onCreated} onUnauthenticated={vi.fn()} />
    ))
    try {
      const modelSelect = await screen.findByLabelText('Model (optional)')
      await vi.waitFor(() => expect(modelSelect.textContent).toContain('Claude Sonnet 4'))
      fireEvent.change(modelSelect, {
        target: { value: encodeModelKey(SLASH_MODEL.provider, SLASH_MODEL.id) },
      })
      flush()
      fireEvent.click(screen.getByRole('button', { name: '+ New session' }))
      await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith(12))
      expect(JSON.parse(bodies[0])).toEqual({
        cwd: '/srv/repo',
        model: { provider: SLASH_MODEL.provider, modelId: SLASH_MODEL.id },
      })
    } finally {
      unmount()
    }
  })

  it('switches model in ModelSwitcher with a slash-containing model id', async () => {
    storeToken('daemon-token')
    const sent: Array<{ url: string; body: string }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/models') return jsonResponse({ models: [SLASH_MODEL] })
        if (url === '/api/conversations/5/model') {
          sent.push({ url, body: typeof init?.body === 'string' ? init.body : '' })
          return jsonResponse({
            ok: true,
            model: { provider: SLASH_MODEL.provider, modelId: SLASH_MODEL.id },
            thinkingLevel: 'off',
          })
        }
        return jsonResponse({})
      })
    )
    const { unmount } = render(() => (
      <ModelSwitcher
        conversationId={5}
        currentModel={{ provider: 'anthropic', modelId: 'claude-haiku-4' }}
        onUnauthenticated={vi.fn()}
      />
    ))
    try {
      const select = await screen.findByLabelText('Conversation model')
      await vi.waitFor(() => expect(select.textContent).toContain('Claude Sonnet 4'))
      fireEvent.change(select, {
        target: { value: encodeModelKey(SLASH_MODEL.provider, SLASH_MODEL.id) },
      })
      await vi.waitFor(() => expect(sent).toHaveLength(1))
      expect(sent[0].url).toBe('/api/conversations/5/model')
      expect(JSON.parse(sent[0].body)).toEqual({
        provider: SLASH_MODEL.provider,
        modelId: SLASH_MODEL.id,
      })
    } finally {
      unmount()
    }
  })
})
