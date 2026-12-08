import { X } from '@/lib/icons'
import {
  type Component,
  createEffect,
  createSignal,
  createTrackedEffect,
  onSettled,
  Show,
  untrack,
} from 'solid-js'
import type { SessionTrajectoryResponse, SessionTreeResponse, TreeEntryNode } from '../../lib/ipc'
import { countLabel, nodeLabel } from './BranchCard'

export function useSessionMapData(opts: {
  getSessionPath: () => string
  getLeafId: () => string | null
  getTreeVersion: () => number
}) {
  const [treeData, setTreeData] = createSignal<SessionTreeResponse | null>(null)
  const [treeLoading, setTreeLoading] = createSignal(true)
  const [treeError, setTreeError] = createSignal<unknown>(null)
  const [trajectoryData, setTrajectoryData] = createSignal<SessionTrajectoryResponse | null>(null)
  const [trajectoryError, setTrajectoryError] = createSignal<unknown>(null)

  let treeReqId = 0
  let trajectoryReqId = 0

  const loadTree = async (sessionPath: string, leafId: string | undefined) => {
    const id = ++treeReqId
    setTreeLoading(true)
    setTreeError(null)
    try {
      const next = await window.openpi.getSessionTree(sessionPath, leafId)
      if (id === treeReqId) setTreeData(next)
    } catch (error) {
      if (id === treeReqId) setTreeError(error)
    } finally {
      if (id === treeReqId) setTreeLoading(false)
    }
  }

  const loadTrajectory = async (sessionPath: string, leafId: string | undefined) => {
    const id = ++trajectoryReqId
    setTrajectoryError(null)
    try {
      const next = await window.openpi.getSessionTrajectory(sessionPath, leafId)
      if (id === trajectoryReqId) setTrajectoryData(next)
    } catch (error) {
      if (id === trajectoryReqId) setTrajectoryError(error)
    }
  }

  createTrackedEffect(() => {
    const sessionPath = opts.getSessionPath()
    const leafId = untrack(() => opts.getLeafId() ?? undefined)
    void loadTree(sessionPath, leafId)
    void loadTrajectory(sessionPath, leafId)
  })

  createEffect(
    () => opts.getTreeVersion(),
    () => {
      const sessionPath = opts.getSessionPath()
      const leafId = opts.getLeafId() ?? undefined
      void loadTree(sessionPath, leafId)
      void loadTrajectory(sessionPath, leafId)
    },
    { defer: true }
  )

  return {
    data: () => (treeError() ? null : treeData()),
    treeLoading,
    treeError,
    trajectoryRows: () => (trajectoryError() ? [] : (trajectoryData()?.rows ?? [])),
  }
}

export interface SessionMapHeaderProps {
  branchCount: number
  forkCount: number
  query: string
  matchCount: number
  entryCount: number
  notice: string | null
  view: 'tree' | 'trajectory'
  onSetView: (view: 'tree' | 'trajectory') => void
  onClose: () => void
}

export const SessionMapHeader: Component<SessionMapHeaderProps> = (props) => (
  <header class="session-map-header">
    <div>
      <h2 class="session-map-title">Session map</h2>
      <p class="session-map-meta">
        {countLabel(props.branchCount, 'branch', 'branches')} ·{' '}
        {countLabel(props.forkCount, 'fork', 'forks')}
        <Show when={props.query.trim()}>
          {' · '}
          {countLabel(props.matchCount, 'match', 'matches')} of{' '}
          {countLabel(props.entryCount, 'entry', 'entries')}
        </Show>
      </p>
      <Show when={props.notice}>
        <p class="session-map-notice">{props.notice}</p>
      </Show>
    </div>
    <div class="session-map-views">
      <button
        type="button"
        class={`session-map-view-btn${props.view === 'tree' ? ' is-active' : ''}`}
        aria-pressed={props.view === 'tree' ? 'true' : 'false'}
        onClick={() => props.onSetView('tree')}
      >
        Tree
      </button>
      <button
        type="button"
        class={`session-map-view-btn${props.view === 'trajectory' ? ' is-active' : ''}`}
        aria-pressed={props.view === 'trajectory' ? 'true' : 'false'}
        onClick={() => props.onSetView('trajectory')}
      >
        Trajectory
      </button>
      <button
        type="button"
        class="session-map-close"
        aria-label="Close session map"
        onClick={() => props.onClose()}
      >
        <X size={14} />
      </button>
    </div>
  </header>
)

export interface SessionMapBranchConfirmProps {
  pendingBranch: TreeEntryNode | null
  isBranching: boolean
  onConfirm: () => void
  onCancel: () => void
}

export const SessionMapBranchConfirm: Component<SessionMapBranchConfirmProps> = (props) => (
  <Show when={props.pendingBranch}>
    {(node) => (
      <div class="session-map-confirm">
        <span>
          Continue from this {nodeLabel(node()).toLowerCase()} entry? The next message becomes its
          child and the session keeps its history.
        </span>
        <div class="session-map-confirm-actions">
          <button
            type="button"
            class="session-map-confirm-primary"
            disabled={props.isBranching}
            onClick={() => props.onConfirm()}
          >
            {props.isBranching ? 'Branching…' : 'Branch here'}
          </button>
          <button type="button" disabled={props.isBranching} onClick={() => props.onCancel()}>
            Cancel
          </button>
        </div>
      </div>
    )}
  </Show>
)

export function useSessionMapKeys(opts: {
  getSearchRef: () => HTMLInputElement | undefined
  pendingBranch: () => TreeEntryNode | null
  setPendingBranch: (node: TreeEntryNode | null) => void
  query: () => string
  setQuery: (value: string) => void
  view: () => 'tree' | 'trajectory'
  cursor: () => number
  nodes: () => TreeEntryNode[]
  moveCursor: (next: number) => void
  startBranch: (node: TreeEntryNode) => void
  confirmBranch: () => Promise<void>
  activate: (node: TreeEntryNode) => void
  onClose: () => void
}): void {
  onSettled(() => {
    opts.getSearchRef()?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        if (opts.pendingBranch()) opts.setPendingBranch(null)
        else if (opts.query().trim()) opts.setQuery('')
        else opts.onClose()
        return
      }
      if (opts.view() !== 'tree') return
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
      if (step !== 0) {
        event.preventDefault()
        opts.moveCursor(opts.cursor() + step)
        return
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        opts.moveCursor(event.key === 'Home' ? 0 : opts.nodes().length - 1)
        return
      }
      if (event.key === 'Enter') {
        if (event.shiftKey) {
          const node = opts.nodes()[opts.cursor()]
          if (!node) return
          event.preventDefault()
          opts.startBranch(node)
          return
        }
        if (opts.pendingBranch()) {
          event.preventDefault()
          void opts.confirmBranch()
          return
        }
        const node = opts.nodes()[opts.cursor()]
        if (!node) return
        event.preventDefault()
        opts.activate(node)
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  })
}
