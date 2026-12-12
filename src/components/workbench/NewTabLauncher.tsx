import {
  CheckCircle2,
  Clock3,
  FilePen,
  FolderOpen,
  GitBranch,
  Globe,
  Loader2,
  MessageCircle,
  Search,
} from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import type { OpenPiSubagentNode } from '../../lib/ipc'
import { isSubagentWorking, subagentDisplayName } from './RightPanelOverview'

export interface NewTabLauncherProps {
  subagents: readonly OpenPiSubagentNode[]
  changeCount: number | null
  reviewChangeCount: number
  onOpenReview: () => void
  onOpenFileSearch: () => void
  onOpenFiles: () => void
  onOpenChanges: () => void
  onOpenHistory: () => void
  onOpenSideQuestion?: () => void
  onOpenBrowser?: () => void
  onOpenSubagent: (childConversationId: number) => void
}

interface LauncherAction {
  id: string
  label: string
  hint: string
  badge?: number
  run: () => void
}

export function NewTabLauncher(props: NewTabLauncherProps) {
  const [query, setQuery] = createSignal('')

  const actions = createMemo<LauncherAction[]>(() => [
    {
      id: 'review',
      label: 'Review',
      hint: 'Inspect last-turn edits and Git diffs',
      badge: props.reviewChangeCount > 0 ? props.reviewChangeCount : undefined,
      run: props.onOpenReview,
    },
    {
      id: 'open-file',
      label: 'Open File',
      hint: 'Quick open workspace file (⌘P)',
      run: props.onOpenFileSearch,
    },
    {
      id: 'files',
      label: 'Files',
      hint: 'Browse workspace file tree',
      run: props.onOpenFiles,
    },
    {
      id: 'changes',
      label: 'Changes',
      hint: 'View Git working tree changes',
      badge: props.changeCount && props.changeCount > 0 ? props.changeCount : undefined,
      run: props.onOpenChanges,
    },
    {
      id: 'history',
      label: 'Git History',
      hint: 'Browse commit log and file diffs',
      run: props.onOpenHistory,
    },
    ...(props.onOpenBrowser
      ? [
          {
            id: 'browser',
            label: 'Browser',
            hint: 'In-app web view for checking dev servers',
            run: () => props.onOpenBrowser?.(),
          },
        ]
      : []),
    ...(props.onOpenSideQuestion
      ? [
          {
            id: 'side-question',
            label: 'Side Question',
            hint: 'Ask a read-only context Q&A (/btw)',
            run: () => props.onOpenSideQuestion?.(),
          },
        ]
      : []),
  ])

  const normalizedQuery = createMemo(() => query().trim().toLowerCase())

  const filteredActions = createMemo(() => {
    const q = normalizedQuery()
    if (!q) return actions()
    return actions().filter(
      (item) => item.label.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q)
    )
  })

  const filteredSubagents = createMemo(() => {
    const q = normalizedQuery()
    const inspectable = props.subagents.filter((node) => node.childConversationIds.length > 0)
    if (!q) return inspectable
    return inspectable.filter((node) => subagentDisplayName(node).toLowerCase().includes(q))
  })

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    const firstAction = filteredActions()[0]
    if (firstAction) {
      firstAction.run()
      return
    }
    const firstSubagent = filteredSubagents()[0]
    const childId = firstSubagent?.childConversationIds[0]
    if (childId !== undefined) {
      props.onOpenSubagent(childId)
      return
    }
    props.onOpenFileSearch()
  }

  const renderIcon = (id: string) => {
    switch (id) {
      case 'review':
        return <FilePen size={14} />
      case 'open-file':
        return <Search size={14} />
      case 'files':
        return <FolderOpen size={14} />
      case 'changes':
        return <GitBranch size={14} />
      case 'side-question':
        return <MessageCircle size={14} />
      case 'browser':
        return <Globe size={14} />
      default:
        return <Clock3 size={14} />
    }
  }

  return (
    <div class="new-tab-launcher">
      <div class="new-tab-launcher-inner">
        <div class="new-tab-search-wrap">
          <Search size={14} class="new-tab-search-icon" />
          <input
            type="text"
            class="new-tab-search-input"
            placeholder="Search actions or subagents…"
            aria-label="Filter new tab actions"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={handleKeyDown}
          />
        </div>

        <Show when={filteredActions().length > 0}>
          <div class="new-tab-section">
            <For each={filteredActions()}>
              {(action) => (
                <button type="button" class="new-tab-item" onClick={action.run}>
                  <span class="new-tab-item-icon">{renderIcon(action.id)}</span>
                  <span class="new-tab-item-text">
                    <span class="new-tab-item-label">{action.label}</span>
                    <span class="new-tab-item-hint">{action.hint}</span>
                  </span>
                  <Show when={action.badge !== undefined}>
                    <span class="rp-badge">{action.badge}</span>
                  </Show>
                </button>
              )}
            </For>
          </div>
        </Show>

        <Show when={filteredSubagents().length > 0}>
          <div class="new-tab-section">
            <div class="new-tab-section-title">Subagents ({filteredSubagents().length})</div>
            <For each={filteredSubagents()}>
              {(node) => {
                const childId = node.childConversationIds[0]
                const working = isSubagentWorking(node)
                return (
                  <button
                    type="button"
                    class="new-tab-item"
                    onClick={() => {
                      if (childId !== undefined) props.onOpenSubagent(childId)
                    }}
                  >
                    <span class="new-tab-item-icon">
                      {working ? (
                        <Loader2 size={14} class="rp-overview-spinner" />
                      ) : (
                        <CheckCircle2 size={14} class="rp-overview-done-icon" />
                      )}
                    </span>
                    <span class="new-tab-item-text">
                      <span class="new-tab-item-label">{subagentDisplayName(node)}</span>
                      <span class="new-tab-item-hint">
                        {working ? 'Working' : 'Completed'}
                        {node.preset ? ` · ${node.preset}` : ''}
                      </span>
                    </span>
                  </button>
                )
              }}
            </For>
          </div>
        </Show>
      </div>
    </div>
  )
}
