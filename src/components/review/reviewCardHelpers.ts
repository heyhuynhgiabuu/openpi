import type { SelectedLineRange } from '@pierre/diffs'
import type { AgentReviewChange, GitChangedFile, GitFileDiff } from '../../lib/ipc'

export type ReviewSource = 'git' | 'last-turn'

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
