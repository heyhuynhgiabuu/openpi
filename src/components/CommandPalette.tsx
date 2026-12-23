import { Search, X } from '@/lib/icons'
import { createTrackedEffect, createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import type { FffFileResult, SessionListItem } from '../lib/ipc'
import {
  commandMatches,
  PaletteItem,
  sessionMatches,
  type PaletteCommand,
  type PaletteResult,
  type PaletteSection,
} from './CommandPaletteItem'
import { useSessionFtsSearch } from './useSessionFtsSearch'

export type { PaletteCommand }

type CommandPaletteProps = {
  cwd: string | null
  workspaceRoot?: string | null
  commands: PaletteCommand[]
  sessions: SessionListItem[]
  onClose: () => void
  onOpenFile: (path: string) => void
  onOpenSession: (session: SessionListItem) => void
}

export function CommandPalette(props: CommandPaletteProps) {
  const [query, setQuery] = createSignal('')
  const [files, setFiles] = createSignal<FffFileResult[]>([])
  const [activeIdx, setActiveIdx] = createSignal(0)
  const [isSearchingFiles, setIsSearchingFiles] = createSignal(false)

  let inputRef: HTMLInputElement | undefined
  let listRef: HTMLDivElement | undefined
  let mounted = true
  let fileSearchRequest = 0

  onSettled(() => {
    mounted = true
    requestAnimationFrame(() => inputRef?.focus())
    return () => {
      mounted = false
    }
  })

  createTrackedEffect(() => {
    const q = query().trim()
    const requestId = ++fileSearchRequest

    if (!q || !props.cwd) {
      setFiles([])
      setIsSearchingFiles(false)
      return
    }

    setIsSearchingFiles(true)
    void window.openpi.fff
      .fileSearch(q, 9, props.cwd)
      .then((items) => {
        if (!mounted || requestId !== fileSearchRequest) return
        setFiles(items)
      })
      .catch(() => {
        if (!mounted || requestId !== fileSearchRequest) return
        setFiles([])
      })
      .finally(() => {
        if (!mounted || requestId !== fileSearchRequest) return
        setIsSearchingFiles(false)
      })
  })

  const normalizedQuery = createMemo(() => query().trim().toLowerCase())
  const ftsHits = useSessionFtsSearch(query, () => props.workspaceRoot ?? props.cwd)

  const commandResults = createMemo<PaletteResult[]>(() =>
    props.commands
      .filter((command) => commandMatches(command, normalizedQuery()))
      .slice(0, normalizedQuery() ? 8 : 9)
      .map((command) => ({
        kind: 'command' as const,
        id: `command:${command.id}`,
        label: command.label,
        description: command.description,
        keys: command.keys,
        run: command.run,
      }))
  )

  const fileResults = createMemo<PaletteResult[]>(() =>
    files().map((file) => ({
      kind: 'file' as const,
      id: `file:${file.relativePath}`,
      file,
      run: () => props.onOpenFile(file.relativePath),
    }))
  )

  const sessionResults = createMemo<PaletteResult[]>(() => {
    const byPath = new Map<string, PaletteResult>()
    for (const session of props.sessions) {
      if (!sessionMatches(session, normalizedQuery())) continue
      byPath.set(session.path, {
        kind: 'session',
        id: `session:${session.path}`,
        session,
        run: () => props.onOpenSession(session),
      })
    }
    const sessionLookup = new Map(props.sessions.map((s) => [s.path, s]))
    const seenFts = new Set<string>()
    for (const hit of ftsHits()) {
      const key = `durable://${hit.conversationId}`
      if (seenFts.has(key)) continue
      seenFts.add(key)
      const existing = byPath.get(key)
      if (existing && existing.kind === 'session') {
        byPath.set(key, { ...existing, snippet: hit.snippet })
        continue
      }
      const matched = sessionLookup.get(key)
      if (!matched) continue
      byPath.set(key, {
        kind: 'session',
        id: `session:${matched.path}`,
        session: matched,
        snippet: hit.snippet,
        run: () => props.onOpenSession(matched),
      })
    }
    return [...byPath.values()].slice(0, 8)
  })

  const sections = createMemo<PaletteSection[]>(() => {
    const next: PaletteSection[] = []
    if (commandResults().length > 0) next.push({ label: 'Commands', items: commandResults() })
    if (fileResults().length > 0) next.push({ label: 'Files', items: fileResults() })
    if (sessionResults().length > 0) next.push({ label: 'Session', items: sessionResults() })
    return next
  })

  const flatResults = createMemo(() => sections().flatMap((section) => section.items))

  createTrackedEffect(() => {
    const total = flatResults().length
    setActiveIdx((idx) => (total > 0 ? Math.min(idx, total - 1) : 0))
  })

  createTrackedEffect(() => {
    const idx = activeIdx()
    listRef?.querySelector(`[data-cpal-idx="${idx}"]`)?.scrollIntoView({ block: 'nearest' })
  })

  const sectionOffset = (sectionIndex: number) =>
    sections()
      .slice(0, sectionIndex)
      .reduce((sum, section) => sum + section.items.length, 0)

  const runActive = () => {
    const item = flatResults()[activeIdx()]
    if (!item) return
    props.onClose()
    item.run()
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      props.onClose()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      setActiveIdx((idx) => Math.min(idx + 1, Math.max(0, flatResults().length - 1)))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      setActiveIdx((idx) => Math.max(idx - 1, 0))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      runActive()
    }
  }

  const handleQuery = (value: string) => {
    setQuery(value)
    setActiveIdx(0)
  }

  const resultCount = createMemo(() => flatResults().length)

  return (
    <div
      class="cpal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) props.onClose()
      }}
    >
      <div class="cpal-panel">
        <div class="cpal-input-row">
          <Search size={15} class="cpal-input-icon" />
          <input
            ref={(el) => {
              inputRef = el
            }}
            class="cpal-input"
            value={query()}
            placeholder="Search files, commands, and sessions"
            onInput={(event) => handleQuery(event.currentTarget.value)}
            onKeyDown={handleKeyDown}
            autocomplete="off"
            spellcheck={false}
          />
          <Show when={query()}>
            <button
              type="button"
              class="cpal-clear"
              onClick={() => handleQuery('')}
              aria-label="Clear search"
              tabindex={-1}
            >
              <X size={13} />
            </button>
          </Show>
        </div>

        <div
          ref={(el) => {
            listRef = el
          }}
          class="cpal-results"
          role="listbox"
        >
          <For each={sections()}>
            {(section, sectionIndex) => {
              const offset = () => sectionOffset(sectionIndex())
              return (
                <section class="cpal-section">
                  <div class="cpal-section-label">{section.label}</div>
                  <For each={section.items}>
                    {(item, itemIndex) => {
                      const idx = () => offset() + itemIndex()
                      const isActive = () => idx() === activeIdx()
                      return (
                        <button
                          type="button"
                          data-cpal-idx={idx()}
                          class={`cpal-item${isActive() ? ' is-active' : ''}`}
                          role="option"
                          aria-selected={isActive() ? 'true' : 'false'}
                          onMouseEnter={() => setActiveIdx(idx())}
                          onClick={() => {
                            setActiveIdx(idx())
                            props.onClose()
                            item.run()
                          }}
                        >
                          <PaletteItem item={item} />
                        </button>
                      )
                    }}
                  </For>
                </section>
              )
            }}
          </For>

          <Show when={isSearchingFiles()}>
            <div class="cpal-searching">Searching files…</div>
          </Show>

          <Show when={!isSearchingFiles() && resultCount() === 0}>
            <div class="cpal-empty">No files, commands, or sessions match “{query()}”.</div>
          </Show>
        </div>

        <div class="cpal-footer">
          <span>↑↓ navigate</span>
          <span>↵ open</span>
          <span>esc close</span>
          <span class="cpal-footer-spacer" />
          <span>
            {resultCount()} result{resultCount() === 1 ? '' : 's'}
          </span>
        </div>
      </div>
    </div>
  )
}
