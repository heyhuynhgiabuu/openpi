import type { SessionListItem } from '../lib/ipc'
import type { SessionSearchHit } from '../lib/ipc/sessionSearch'
import { sessionMatches, type PaletteResult } from './CommandPaletteItem'

export function synthesizeSessionItemFromHit(hit: SessionSearchHit): SessionListItem {
  const workspaceName = hit.workspacePath.split(/[\\/]/).filter(Boolean).pop() ?? hit.workspacePath
  return {
    path: `durable://${hit.conversationId}`,
    id: `durable-${hit.conversationId}`,
    cwd: hit.workspacePath,
    workspacePath: hit.workspacePath,
    workspaceName,
    title: hit.title || `Session ${hit.conversationId}`,
    createdAt: '',
    updatedAt: '',
    messageCount: 0,
    firstMessage: hit.snippet,
    parentSessionPath: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
    entryCount: 0,
    branchCount: 1,
    lastModel: '',
    active: false,
  }
}

export function buildPaletteSessionResults(
  sessions: readonly SessionListItem[],
  ftsHits: readonly SessionSearchHit[],
  normalizedQuery: string,
  onOpenSession: (session: SessionListItem) => void
): PaletteResult[] {
  const byPath = new Map<string, PaletteResult>()
  for (const session of sessions) {
    if (!sessionMatches(session, normalizedQuery)) continue
    byPath.set(session.path, {
      kind: 'session',
      id: `session:${session.path}`,
      session,
      run: () => onOpenSession(session),
    })
  }
  const sessionLookup = new Map(sessions.map((s) => [s.path, s]))
  const seenFts = new Set<string>()
  for (const hit of ftsHits) {
    const key = `durable://${hit.conversationId}`
    if (seenFts.has(key)) continue
    seenFts.add(key)
    const existing = byPath.get(key)
    if (existing && existing.kind === 'session') {
      byPath.set(key, { ...existing, snippet: hit.snippet })
      continue
    }
    const matched = sessionLookup.get(key) ?? synthesizeSessionItemFromHit(hit)
    byPath.set(key, {
      kind: 'session',
      id: `session:${matched.path}`,
      session: matched,
      snippet: hit.snippet,
      run: () => onOpenSession(matched),
    })
  }
  return [...byPath.values()].slice(0, 8)
}
