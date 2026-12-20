import type { SessionHistoryMessage } from '../../lib/ipc'
import type { ToolCard } from '../../types/session'
import { isChecklistToolCard } from './checklistSteps'

export type Segment =
  | { kind: 'rail'; cards: ToolCard[]; id: string }
  | { kind: 'thinking'; content: string; streaming?: boolean; durationMs?: number; id: string }
  | { kind: 'text'; content: string; streaming?: boolean; id: string }

export type NarrativeChunk =
  | {
      kind: 'work'
      id: string
      segments: Segment[]
      durationMs: number
      followedByText: boolean
      preparingToolCount?: number
    }
  | {
      kind: 'text'
      id: string
      content: string
      streaming?: boolean
    }

export function formatWorkDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return s > 0 ? `${m}m ${s}s` : `${m}m`
}

export function buildSegments(messages: SessionHistoryMessage[]): Segment[] {
  const segs: Segment[] = []
  let rail: ToolCard[] = []
  let railAnchorId: string | undefined

  for (const msg of messages) {
    if (msg.thinking) {
      if (rail.length > 0) {
        segs.push({ kind: 'rail', cards: [...rail], id: `rail-${railAnchorId}` })
        rail = []
        railAnchorId = undefined
      }
      segs.push({
        kind: 'thinking',
        content: msg.thinking,
        streaming: msg.streaming,
        id: `${msg.id}:thinking`,
      })
    }
    const inlineToolCards = msg.toolCards.filter((card) => !isChecklistToolCard(card))
    if (inlineToolCards.length > 0) {
      if (railAnchorId === undefined) railAnchorId = inlineToolCards[0].toolCallId
      rail.push(...inlineToolCards)
    }
    if (msg.text) {
      if (rail.length > 0) {
        segs.push({ kind: 'rail', cards: [...rail], id: `rail-${railAnchorId}` })
        rail = []
        railAnchorId = undefined
      }
      segs.push({ kind: 'text', content: msg.text, streaming: msg.streaming, id: msg.id })
    }
  }

  if (rail.length > 0) segs.push({ kind: 'rail', cards: rail, id: `rail-${railAnchorId}` })
  return segs
}

export function isWorkChunkFoldable(
  segments: readonly Segment[],
  hasFinalText: boolean,
  showReasoningSummaries: boolean
): boolean {
  let visibleCount = 0
  let toolCount = 0
  for (const seg of segments) {
    if (!showReasoningSummaries && seg.kind === 'thinking') continue
    visibleCount += 1
    if (seg.kind === 'rail') toolCount += seg.cards.length
  }
  return visibleCount > 0 && (hasFinalText || toolCount >= 2)
}

export function splitTurnSegments(segments: readonly Segment[]): {
  workSegments: Segment[]
  finalText: Extract<Segment, { kind: 'text' }> | null
} {
  const last = segments[segments.length - 1]
  if (last && last.kind === 'text') {
    return { workSegments: segments.slice(0, -1), finalText: last }
  }
  return { workSegments: [...segments], finalText: null }
}

export function buildNarrativeChunks(messages: SessionHistoryMessage[]): NarrativeChunk[] {
  const chunks: NarrativeChunk[] = []
  let work: Segment[] = []
  let rail: ToolCard[] = []
  let railAnchorId: string | undefined
  let workDurationMs = 0
  let workPreparingCount = 0
  let workChunkIdx = 0

  const flushRail = () => {
    if (rail.length === 0) return
    work.push({ kind: 'rail', cards: [...rail], id: `rail-${railAnchorId}` })
    rail = []
    railAnchorId = undefined
  }

  const flushWork = (followedByText: boolean) => {
    flushRail()
    if (work.length === 0 && workPreparingCount === 0) return
    const chunk: Extract<NarrativeChunk, { kind: 'work' }> = {
      kind: 'work',
      id: `work-${workChunkIdx}`,
      segments: [...work],
      durationMs: workDurationMs,
      followedByText,
    }
    if (workPreparingCount > 0) chunk.preparingToolCount = workPreparingCount
    chunks.push(chunk)
    workChunkIdx += 1
    work = []
    workDurationMs = 0
    workPreparingCount = 0
  }

  for (const msg of messages) {
    const inlineTools = msg.toolCards.filter((card) => !isChecklistToolCard(card))
    if (msg.thinking) {
      flushRail()
      work.push({
        kind: 'thinking',
        content: msg.thinking,
        streaming: msg.streaming,
        id: `${msg.id}:thinking`,
      })
    }
    if (inlineTools.length > 0) {
      if (railAnchorId === undefined) railAnchorId = inlineTools[0].toolCallId
      rail.push(...inlineTools)
    }
    if (msg.preparingToolCount && msg.preparingToolCount > 0) {
      workPreparingCount += msg.preparingToolCount
    }
    if (msg.thinking || inlineTools.length > 0) {
      workDurationMs += msg.durationMs ?? 0
    }
    if (msg.text) {
      flushWork(true)
      chunks.push({ kind: 'text', id: msg.id, content: msg.text, streaming: msg.streaming })
    }
  }

  flushWork(false)
  return chunks
}
