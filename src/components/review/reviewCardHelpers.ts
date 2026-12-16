import type { SelectedLineRange } from '@pierre/diffs'
import type { AgentReviewChange, GitChangedFile, GitFileDiff } from '../../lib/ipc'
import { isRemoteWorkspaceKey, parseWorkspaceLocation } from '../../lib/workspaceLocation'

export function normalizeReviewPath(rawPath: string, cwd: string): string {
  const clean = rawPath.trim().replace(/\\/g, '/')
  if (!clean) return ''
  let baseCwd = cwd.trim()
  if (isRemoteWorkspaceKey(baseCwd)) {
    try {
      const parsed = parseWorkspaceLocation(baseCwd)
      if (parsed.kind === 'remote') baseCwd = parsed.remoteCwd
    } catch {
      // Fall back to raw cwd string if workspace key is malformed.
    }
  }
  const normCwd = baseCwd.replace(/\\/g, '/').replace(/\/+$/, '')
  const rel = normCwd && clean.startsWith(`${normCwd}/`) ? clean.slice(normCwd.length + 1) : clean
  return rel.replace(/^\.\//, '')
}

export function scrollReviewPathIntoView(
  listRef: HTMLDivElement | undefined,
  targetPath: string
): void {
  if (!listRef) return
  requestAnimationFrame(() => {
    const nodes = listRef.querySelectorAll<HTMLElement>('[data-review-path]')
    for (const el of nodes) {
      if (el.dataset.reviewPath === targetPath) {
        el.scrollIntoView({ block: 'nearest' })
        break
      }
    }
  })
}

export type ReviewSource = 'git' | 'last-turn'

export interface AgentReviewController {
  changes: AgentReviewChange[]
  error: string | null
  keep: (id: string) => Promise<void>
  revert: (id: string) => Promise<void>
  keepHunk: (id: string, index: number) => Promise<void>
  revertHunk: (id: string, index: number) => Promise<void>
  revertAll: () => Promise<void>
  clear: () => Promise<void>
}

export interface ReviewGitSelection {
  path: string
  nonce: number
}

export type GitDiffState =
  | { status: 'loading' }
  | { status: 'loaded'; diff: GitFileDiff | null }
  | { status: 'error'; message: string }

export interface ReviewItem {
  id: string
  path: string
  statusLabel: string
  added: number
  removed: number
  kind: 'git' | 'agent'
  gitFile?: GitChangedFile
  agentChange?: AgentReviewChange
}

export function reviewStatusLabel(
  status: GitChangedFile['status'] | AgentReviewChange['status']
): string {
  if (status === '?' || status === 'A' || status === 'created') return 'Added'
  if (status === 'D' || status === 'deleted') return 'Deleted'
  if (status === 'R') return 'Renamed'
  if (status === 'U') return 'Conflict'
  return 'Modified'
}

export function buildAgentReviewItems(changes: readonly AgentReviewChange[]): ReviewItem[] {
  return changes.map((change) => ({
    id: change.id,
    path: change.path,
    statusLabel: reviewStatusLabel(change.status),
    added: change.totalAdded,
    removed: change.totalRemoved,
    kind: 'agent',
    agentChange: change,
  }))
}

export function buildGitReviewItems(files: readonly GitChangedFile[]): ReviewItem[] {
  return files.map((file) => ({
    id: `git:${file.path}`,
    path: file.path,
    statusLabel: reviewStatusLabel(file.status),
    added: file.added,
    removed: file.removed,
    kind: 'git',
    gitFile: file,
  }))
}

export function lineRangeLabel(range: SelectedLineRange): string {
  const start = Math.min(range.start, range.end)
  const end = Math.max(range.start, range.end)
  return start === end ? `line ${start}` : `lines ${start}-${end}`
}

export function rangeContainsLine(range: SelectedLineRange, line: SelectedLineRange): boolean {
  const start = Math.min(range.start, range.end)
  const end = Math.max(range.start, range.end)
  const lineNumber = line.start
  const lineSide = line.side ?? 'additions'
  const startSide = range.side ?? range.endSide ?? 'additions'
  const endSide = range.endSide ?? startSide
  const sameSide = startSide === endSide ? lineSide === startSide : true
  return lineNumber >= start && lineNumber <= end && sameSide
}
