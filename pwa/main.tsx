/**
 * pwa/main — the remote PWA: pair once, then monitor.
 *
 * A tiny two-view state machine (pair | monitor) with three monitor tabs
 * (Live / Sessions / Turn changes). Gate cards float above every tab: they
 * are the one approval surface and must always be visible. The SSE stream
 * stays open across tabs so gate snapshots stay current.
 */
import type { Component } from 'solid-js'
import { createTrackedEffect, createSignal, Show } from 'solid-js'
import { render } from '@solidjs/web'
import {
  ApiError,
  api,
  clearToken,
  parseDurableConversationId,
  remoteCapabilitiesSchema,
  storedToken,
  type RemoteCapabilities,
  type RemoteGate,
} from './api'
import { GateCards } from './GateCards'
import { LiveView } from './LiveView'
import { openEventStream } from './sse'
import { Pair } from './Pair'
import { SessionList } from './SessionList'
import './styles.css'

interface TurnChanges {
  changes: Array<{ path: string; status: string; totalAdded: number; totalRemoved: number }>
}

const App: Component = () => {
  const [paired, setPaired] = createSignal(Boolean(storedToken()))
  const [tab, setTab] = createSignal<'live' | 'sessions' | 'turns'>('live')
  const [gates, setGates] = createSignal<RemoteGate[]>([])
  const [capabilities, setCapabilities] = createSignal<RemoteCapabilities>({
    controlEnabled: false,
    hasActiveSession: false,
  })
  const [capabilitiesLoaded, setCapabilitiesLoaded] = createSignal(false)
  const [turns, setTurns] = createSignal<TurnChanges | null>(null)
  const [unpairNotice, setUnpairNotice] = createSignal('')
  const [selectedConversationId, setSelectedConversationId] = createSignal<number | null>(null)

  const refreshGates = async (): Promise<void> => {
    try {
      setGates((await api.gates()).gates)
    } catch {
      // The stream refresh will correct the snapshot.
    }
  }

  const handleRevoked = (): void => {
    setSelectedConversationId(null)
    setCapabilities({ controlEnabled: false, hasActiveSession: false })
    setCapabilitiesLoaded(false)
    setUnpairNotice('This device was revoked on the desktop.')
    setPaired(false)
  }

  // Stream lifecycle follows pairing: revoked (401) closes the stream and
  // drops back to the pair screen; a fresh pair opens a fresh stream.
  createTrackedEffect(() => {
    if (!paired()) return
    let disposed = false
    let sawStreamCapabilities = false
    void refreshGates()
    void api
      .capabilities()
      .then((next) => {
        if (disposed) return
        if (!sawStreamCapabilities) setCapabilities(next)
        setCapabilitiesLoaded(true)
      })
      .catch((err: unknown) => {
        if (disposed) return
        if (err instanceof ApiError && err.status === 401) {
          handleRevoked()
          return
        }
        setCapabilitiesLoaded(true)
      })
    const close = openEventStream((frame) => {
      if (disposed) return
      if (frame.event === 'unauthorized') {
        handleRevoked()
        return
      }
      if (frame.event === 'gate_update')
        setGates((frame.data as { gates?: RemoteGate[] }).gates ?? [])
      if (frame.event === 'control_update') {
        const parsed = remoteCapabilitiesSchema.safeParse(frame.data)
        if (parsed.success) {
          sawStreamCapabilities = true
          setCapabilities(parsed.data)
          setCapabilitiesLoaded(true)
        }
      }
    })
    return () => {
      disposed = true
      close()
    }
  })

  createTrackedEffect(() => {
    if (!paired() || !capabilities().multiSession || selectedConversationId() !== null) return
    let cancelled = false
    void api
      .sessionList()
      .then((result) => {
        if (cancelled || selectedConversationId() !== null) return
        for (const item of result.sessions) {
          const convId = parseDurableConversationId(item.path)
          if (convId !== null) {
            setSelectedConversationId(convId)
            return
          }
        }
      })
      .catch((err: unknown) => {
        if (!cancelled && err instanceof ApiError && err.status === 401) {
          handleRevoked()
        }
      })
    return () => {
      cancelled = true
    }
  })

  const loadTurns = async (): Promise<void> => {
    try {
      setTurns(await api.turnChanges())
    } catch {
      setTurns({ changes: [] })
    }
  }

  const selectTab = (next: 'live' | 'sessions' | 'turns'): void => {
    setTab(next)
    if (next === 'turns') void loadTurns()
  }

  const unpair = (): void => {
    clearToken()
    setSelectedConversationId(null)
    setCapabilities({ controlEnabled: false, hasActiveSession: false })
    setCapabilitiesLoaded(false)
    setUnpairNotice('Pairing cleared on this device. The desktop device entry should be revoked.')
    setPaired(false)
  }

  return (
    <main>
      <Show
        when={paired()}
        fallback={
          <div>
            <Pair onPaired={() => setPaired(true)} />
            <Show when={unpairNotice()}>
              <p class="muted">{unpairNotice()}</p>
            </Show>
          </div>
        }
      >
        <div class="tabs">
          <button class={tab() === 'live' ? 'active' : undefined} onClick={() => selectTab('live')}>
            Live
          </button>
          <button
            class={tab() === 'sessions' ? 'active' : undefined}
            onClick={() => selectTab('sessions')}
          >
            Sessions
          </button>
          <button
            class={tab() === 'turns' ? 'active' : undefined}
            onClick={() => selectTab('turns')}
          >
            Changes
          </button>
        </div>

        <GateCards
          state={{ pending: gates(), notice: '' }}
          controlEnabled={capabilities().controlEnabled}
          onUnauthenticated={handleRevoked}
        />

        <Show when={tab() === 'live' && capabilitiesLoaded()}>
          <LiveView
            controlEnabled={capabilities().controlEnabled}
            hasActiveSession={capabilities().hasActiveSession}
            multiSession={capabilities().multiSession}
            selectedConversationId={selectedConversationId()}
            browserAvailable={capabilities().browserAvailable}
            onOpenSessions={() => selectTab('sessions')}
            onUnauthenticated={handleRevoked}
          />
        </Show>
        <Show when={tab() === 'sessions'}>
          <SessionList
            multiSession={capabilities().multiSession}
            controlEnabled={capabilities().controlEnabled}
            selectedConversationId={selectedConversationId()}
            onSelectConversation={(conversationId) => {
              setSelectedConversationId(conversationId)
              selectTab('live')
            }}
            onUnauthenticated={handleRevoked}
          />
        </Show>
        <Show when={tab() === 'turns'}>
          <div>
            <h1>Turn changes</h1>
            <Show when={(turns()?.changes.length ?? 0) === 0}>
              <p class="muted">No unreviewed changes from the last turn.</p>
            </Show>
            {turns()?.changes.map((change) => (
              <div class="card">
                <div class="row">
                  <strong>{change.path}</strong>
                  <span class="badge">{change.status}</span>
                </div>
                <div class="diff">
                  <span class="add">+{change.totalAdded}</span>{' '}
                  <span class="del">−{change.totalRemoved}</span>
                </div>
              </div>
            ))}
          </div>
        </Show>

        <p>
          <button class="secondary" onClick={unpair}>
            Unpair this device
          </button>
        </p>
      </Show>
    </main>
  )
}

export default App

const root = document.getElementById('root')
if (root) render(() => <App />, root)
