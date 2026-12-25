import { ArrowLeft, RefreshCw, Terminal } from '@/lib/icons'
import { createMemo, createSignal, createTrackedEffect, For, Show, untrack } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import type { PtySessionInfo } from '../../lib/ipc/api'
import type { Message } from '../../types/session'
import { ArtifactPreview } from '../ArtifactPreview'
import { extractArtifactsFromMessages } from '../conversation/artifactMeta'
import { MobileLivePreviews } from './MobileLivePreviews'
import { appendPtyLogChunk, createPtyLogParser } from './mobilePtyLog'

export type MobilePreviewTab = 'artifacts' | 'live' | 'logs'

export interface MobilePreviewLogsProps {
  cwd: string
  messages: readonly Message[]
  initialArtifactId?: string | null
  onBack: () => void
}

/**
 * Full-screen mobile surface for sandboxed `coca.artifact` previews and read-only workspace PTY
 * log tails. Always detaches (never kills) PTY sessions on switch or unmount.
 */
export function MobilePreviewLogs(props: MobilePreviewLogsProps) {
  const artifacts = createMemo(() => extractArtifactsFromMessages(props.messages))
  const [tab, setTab] = createSignal<MobilePreviewTab>(
    untrack(() => (props.initialArtifactId || artifacts().length > 0 ? 'artifacts' : 'logs'))
  )
  const [selectedArtifactId, setSelectedArtifactId] = createSignal<string | null>(
    props.initialArtifactId ?? null
  )
  const [ptySessions, setPtySessions] = createSignal<PtySessionInfo[]>([])
  const [selectedPtyId, setSelectedPtyId] = createSignal<string | null>(null)
  const [logText, setLogText] = createSignal('')
  const [logError, setLogError] = createSignal<string | null>(null)
  const [loadingPtys, setLoadingPtys] = createSignal(false)
  const refreshIconClass = createMemo(() => (loadingPtys() ? 'is-spinning' : ''))
  let logPreRef: HTMLPreElement | undefined

  const activeArtifactId = createMemo(() => {
    const list = artifacts()
    const current = selectedArtifactId()
    if (current && list.some((a) => a.artifactId === current)) return current
    return list.at(-1)?.artifactId ?? null
  })

  const loadWorkspacePtys = async () => {
    const pty = window.openpi?.pty
    if (!runtimeCapabilities().controlEnabled || !pty?.list || !pty.attach) {
      setPtySessions([])
      setSelectedPtyId(null)
      return
    }
    setLoadingPtys(true)
    setLogError(null)
    try {
      const all = await pty.list()
      const matching = all.filter((s) => s.alive && s.cwd === props.cwd)
      setPtySessions(matching)
      setSelectedPtyId((prev) =>
        prev && matching.some((s) => s.id === prev) ? prev : (matching[0]?.id ?? null)
      )
    } catch (err) {
      setLogError(err instanceof Error ? err.message : 'Failed to list terminals.')
    } finally {
      setLoadingPtys(false)
    }
  }

  createTrackedEffect(() => {
    void props.cwd
    if (tab() === 'logs') void loadWorkspacePtys()
  })

  createTrackedEffect(() => {
    if (tab() !== 'logs') return
    const ptyId = selectedPtyId()
    const pty = window.openpi?.pty
    if (!ptyId || !runtimeCapabilities().controlEnabled || !pty?.attach) return

    let disposed = false
    const parser = createPtyLogParser()
    setLogText('')
    setLogError(null)

    const unsubData = pty.onData(({ id, data }) => {
      if (disposed || id !== ptyId) return
      // Reconnect replay prepends `ESC[2J ESC[H` (see webOpenPiPty); reset any dropped mid-sequence state.
      if (data.startsWith('\x1b[2J\x1b[H')) parser.reset()
      setLogText((prev) => parser.append(prev, data))
      if (logPreRef) logPreRef.scrollTop = logPreRef.scrollHeight
    })
    const unsubExit = pty.onExit(({ id, disconnected }) => {
      if (disposed || id !== ptyId) return
      parser.reset()
      const note = disconnected ? '\n[Connection lost]\n' : '\n[Process exited]\n'
      setLogText((prev) => appendPtyLogChunk(prev, note))
    })

    void pty.attach(ptyId).catch((err: unknown) => {
      if (!disposed) {
        setLogError(err instanceof Error ? err.message : 'Unable to attach terminal logs.')
      }
    })

    return () => {
      disposed = true
      unsubData()
      unsubExit()
      // Mandatory invariant: mobile log viewer detaches only (cancelling in-flight attach too), never kills host PTYs.
      pty.detach?.(ptyId)
    }
  })

  const canAttachLogs = () =>
    runtimeCapabilities().controlEnabled &&
    Boolean(window.openpi?.pty?.list && window.openpi?.pty?.attach)

  return (
    <div class="mobile-surface mobile-preview" data-mobile-surface="preview">
      <header class="mobile-header">
        <button
          type="button"
          class="mobile-icon-btn"
          aria-label="Back to Live Run"
          onClick={props.onBack}
        >
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <div class="mobile-segmented" role="group" aria-label="Preview mode">
          <button
            type="button"
            class={`mobile-seg-btn${tab() === 'artifacts' ? ' is-active' : ''}`}
            aria-pressed={tab() === 'artifacts' ? 'true' : 'false'}
            onClick={() => setTab('artifacts')}
          >
            Artifacts ({artifacts().length})
          </button>
          <button
            type="button"
            class={`mobile-seg-btn${tab() === 'live' ? ' is-active' : ''}`}
            aria-pressed={tab() === 'live' ? 'true' : 'false'}
            onClick={() => setTab('live')}
          >
            Live
          </button>
          <button
            type="button"
            class={`mobile-seg-btn${tab() === 'logs' ? ' is-active' : ''}`}
            aria-pressed={tab() === 'logs' ? 'true' : 'false'}
            onClick={() => setTab('logs')}
          >
            Logs
          </button>
        </div>
        <Show when={tab() === 'logs' && canAttachLogs()}>
          <button
            type="button"
            class="mobile-icon-btn"
            aria-label="Refresh terminals"
            disabled={loadingPtys()}
            onClick={() => void loadWorkspacePtys()}
          >
            <RefreshCw size={18} class={refreshIconClass()} aria-hidden="true" />
          </button>
        </Show>
      </header>

      <Show when={tab() === 'artifacts'}>
        <div class="mobile-preview-artifact-pane">
          <Show when={artifacts().length > 1}>
            <div class="mobile-chip-strip" role="group" aria-label="Published artifacts">
              <For each={artifacts()}>
                {(art) => (
                  <button
                    type="button"
                    class={`mobile-filter-btn${activeArtifactId() === art.artifactId ? ' is-active' : ''}`}
                    onClick={() => setSelectedArtifactId(art.artifactId)}
                  >
                    {art.title} (v{art.version})
                  </button>
                )}
              </For>
            </div>
          </Show>
          <Show
            when={activeArtifactId()}
            fallback={<p class="mobile-empty-note">No published artifacts in this session yet.</p>}
          >
            {(id) => <ArtifactPreview artifactId={id()} />}
          </Show>
        </div>
      </Show>

      <Show when={tab() === 'live'}>
        <MobileLivePreviews cwd={props.cwd} />
      </Show>

      <Show when={tab() === 'logs'}>
        <div class="mobile-preview-logs-pane">
          <Show
            when={canAttachLogs()}
            fallback={
              <p class="mobile-empty-note">
                Terminal logs require control mode on the daemon host.
              </p>
            }
          >
            <Show when={ptySessions().length > 0}>
              <div class="mobile-chip-strip" role="group" aria-label="Active workspace terminals">
                <For each={ptySessions()}>
                  {(s, idx) => (
                    <button
                      type="button"
                      class={`mobile-filter-btn${selectedPtyId() === s.id ? ' is-active' : ''}`}
                      onClick={() => setSelectedPtyId(s.id)}
                    >
                      <Terminal size={12} aria-hidden="true" />
                      <span>Shell {idx() + 1}</span>
                    </button>
                  )}
                </For>
                <button type="button" class="mobile-filter-btn" onClick={() => setLogText('')}>
                  Clear
                </button>
              </div>
            </Show>
            <Show when={logError()}>{(msg) => <div class="mobile-error-banner">{msg()}</div>}</Show>
            <Show
              when={selectedPtyId()}
              fallback={
                <p class="mobile-empty-note">
                  No running workspace terminals to tail. Open a terminal on desktop to stream logs
                  here read-only.
                </p>
              }
            >
              <pre ref={logPreRef} class="mobile-pty-log" aria-label="Read-only terminal log tail">
                {logText() || 'Waiting for terminal output…'}
              </pre>
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  )
}
