/**
 * SessionMap — read-only view of the session tree Pi stores in the JSONL file.
 *
 * Pi sessions are trees (parentId branching, compaction entries, labels), not
 * flat chats. This overlay renders every root-to-leaf branch, marks the active
 * leaf, lists fork points, and filters entries by text. Data comes from main via
 * GET_SESSION_TREE — the renderer never parses JSONL or imports the Pi SDK.
 */
import { Search } from '@/lib/icons'
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  createTrackedEffect,
  For,
  Show,
  untrack,
} from 'solid-js'
import type { TreeEntryNode } from '../../lib/ipc'
import { BranchCard, isNavigable, nodeDetail, nodeLabel, type VisibleBranch } from './BranchCard'
import {
  SessionMapBranchConfirm,
  SessionMapHeader,
  useSessionMapData,
  useSessionMapKeys,
} from './SessionMapChrome'
import { TrajectoryLedger } from './TrajectoryLedger'
import { useOverlayRegistration } from '../../lib/overlayState'

export interface SessionMapProps {
  sessionPath: string
  /**
   * Leaf the session is on when it is not the file's last entry (a branch
   * switch moves Pi's leaf without writing an entry).
   */
  leafId: string | null
  /** Increments when Pi writes an entry; the tree reloads on change. */
  treeVersion: number
  onClose: () => void
  /** True when the conversation has this entry loaded, so jumping to it will land somewhere. */
  isEntryLoaded: (entryId: string) => boolean
  onNavigate: (entryId: string) => void
  /** Continue the session from this entry; rejects with the reason it could not. */
  onBranchFrom: (entryId: string) => Promise<void>
}

export const SessionMap: Component<SessionMapProps> = (props) => {
  useOverlayRegistration(() => true)
  const { data, treeLoading, treeError, trajectoryRows } = useSessionMapData({
    getSessionPath: () => props.sessionPath,
    getLeafId: () => props.leafId,
    getTreeVersion: () => props.treeVersion,
  })
  const [view, setView] = createSignal<'tree' | 'trajectory'>('tree')
  const [query, setQuery] = createSignal('')
  const [cursor, setCursor] = createSignal(0)
  const [cursorMoved, setCursorMoved] = createSignal(false)
  const [notice, setNotice] = createSignal<string | null>(null)
  // Entry the user asked to continue from, held until they confirm: moving the
  // leaf changes where the next message lands, so it is never a single click.
  const [pendingBranch, setPendingBranch] = createSignal<TreeEntryNode | null>(null)
  const [isBranching, setIsBranching] = createSignal(false)
  let listRef: HTMLDivElement | undefined
  let searchRef: HTMLInputElement | undefined

  const matches = (node: TreeEntryNode) => {
    const needle = query().trim().toLowerCase()
    if (!needle) return true
    return `${nodeLabel(node)} ${nodeDetail(node)}`.toLowerCase().includes(needle)
  }

  // Branches keep their original number so "Branch 2" stays Branch 2 while a
  // filter hides the branches that have no match. Each visible branch carries
  // the offset of its first node, because the cursor addresses nodes by their
  // position in the flat list of visible nodes.
  const branches = createMemo<VisibleBranch[]>(() => {
    const visible: VisibleBranch[] = []
    let offset = 0
    for (const [index, branch] of (data()?.branches ?? []).entries()) {
      const nodes = branch.nodes.filter(matches)
      if (nodes.length === 0) continue
      visible.push({ leafId: branch.leafId, position: index + 1, offset, nodes })
      offset += nodes.length
    }
    return visible
  })
  const nodes = createMemo(() => branches().flatMap((branch) => branch.nodes))
  const entryCount = () =>
    (data()?.branches ?? []).reduce((sum, branch) => sum + branch.nodes.length, 0)

  // The cursor sits on the leaf the session is at, or on the first match when a
  // filter hides it. It stops following once the user moves it, so a live reload
  // (Pi writing entries) never yanks the cursor off the entry they are on.
  const placeCursor = () => {
    const index = nodes().findIndex((node) => node.id === data()?.activeLeafId)
    setCursor(index >= 0 ? index : 0)
  }

  createEffect(
    query,
    () => {
      setCursorMoved(false)
      untrack(placeCursor)
    },
    { defer: true }
  )

  createTrackedEffect(() => {
    if (!data() || cursorMoved()) return
    placeCursor()
  })

  createEffect(cursor, (index) => {
    listRef?.querySelector(`[data-map-idx="${index}"]`)?.scrollIntoView({ block: 'nearest' })
  })

  const activate = (node: TreeEntryNode) => {
    if (!isNavigable(node)) {
      setNotice('This entry has no message in the conversation.')
      return
    }
    if (!props.isEntryLoaded(node.id)) {
      setNotice(
        'Not loaded in the conversation yet — scroll back in the chat to load older history.'
      )
      return
    }
    props.onNavigate(node.id)
    props.onClose()
  }

  const startBranch = (node: TreeEntryNode) => {
    setNotice(null)
    setPendingBranch(node)
  }

  const confirmBranch = async () => {
    const node = pendingBranch()
    if (!node || isBranching()) return
    setIsBranching(true)
    try {
      await props.onBranchFrom(node.id)
      props.onClose()
    } catch (error) {
      setPendingBranch(null)
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setIsBranching(false)
    }
  }

  const moveCursor = (next: number) => {
    const total = nodes().length
    if (total === 0) return
    setCursorMoved(true)
    setCursor(Math.max(0, Math.min(next, total - 1)))
    setNotice(null)
  }

  useSessionMapKeys({
    getSearchRef: () => searchRef,
    pendingBranch,
    setPendingBranch,
    query,
    setQuery,
    view,
    cursor,
    nodes,
    moveCursor,
    startBranch,
    confirmBranch,
    activate,
    onClose: () => props.onClose(),
  })

  return (
    <div
      class="session-map"
      role="dialog"
      aria-modal="true"
      aria-label="Session map"
      onMouseDown={(event) => {
        // mousedown, not click: releasing a text selection outside the panel
        // must not close the map.
        if (event.currentTarget === event.target) props.onClose()
      }}
    >
      <div class="session-map-shell">
        <SessionMapHeader
          branchCount={data()?.branches.length ?? 0}
          forkCount={data()?.forkPoints.length ?? 0}
          query={query()}
          matchCount={nodes().length}
          entryCount={entryCount()}
          notice={notice()}
          view={view()}
          onSetView={setView}
          onClose={props.onClose}
        />

        <Show when={treeLoading()}>
          <div class="session-map-empty">Loading session tree…</div>
        </Show>
        <Show when={treeError()}>
          <div class="session-map-empty">Could not load the session tree.</div>
        </Show>
        <Show when={data()}>
          {(payload) => (
            <Show
              when={entryCount() > 0}
              fallback={<div class="session-map-empty">This session has no entries yet.</div>}
            >
              <div class="session-map-search-row">
                <Search size={13} class="session-map-search-icon" />
                <input
                  ref={searchRef}
                  type="text"
                  class="session-map-search-input"
                  aria-label="Filter session entries"
                  placeholder="Filter entries by text…"
                  value={query()}
                  onInput={(event) => setQuery(event.currentTarget.value)}
                />
              </div>
              <SessionMapBranchConfirm
                pendingBranch={pendingBranch()}
                isBranching={isBranching()}
                onConfirm={() => void confirmBranch()}
                onCancel={() => setPendingBranch(null)}
              />
              <Show
                when={view() === 'tree'}
                fallback={
                  <TrajectoryLedger
                    rows={trajectoryRows()}
                    query={query()}
                    isEntryLoaded={props.isEntryLoaded}
                    onNavigate={(entryId) => {
                      props.onNavigate(entryId)
                      props.onClose()
                    }}
                    onNotice={setNotice}
                  />
                }
              >
                <Show
                  when={nodes().length > 0}
                  fallback={
                    <div class="session-map-empty">No entries match “{query().trim()}”.</div>
                  }
                >
                  <div class="session-map-branches" ref={listRef}>
                    <For each={branches()}>
                      {(branch) => (
                        <BranchCard
                          branch={branch}
                          activeLeafId={payload().activeLeafId}
                          cursor={cursor()}
                          onFocusNode={moveCursor}
                          onActivateNode={activate}
                          onStartBranch={startBranch}
                        />
                      )}
                    </For>
                  </div>
                </Show>
              </Show>
            </Show>
          )}
        </Show>
      </div>
    </div>
  )
}
