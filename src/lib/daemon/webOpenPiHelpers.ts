import { z } from 'zod'
import { parseDurableConversationId } from '../conversationViewAdapter'
import type { UsageSummary } from '../ipc'

export const createdConversationSchema = z.object({
  conversationId: z.number().int().positive(),
  sessionPath: z.string().min(1),
  rootCwd: z.string().min(1).optional(),
  worktreeBranch: z.string().min(1).optional(),
})

export const navigateResultSchema = z.object({
  cancelled: z.boolean(),
  leafId: z.string().nullable(),
  activeConversationId: z.number().int().positive(),
  editorText: z.string().optional(),
})

export const appInfoRpcSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
})

const EMPTY_USAGE_TOTALS = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
  durationMs: 0,
  cost: 0,
  turnCount: 0,
  sessionCount: 0,
}

export const EMPTY_USAGE_SUMMARY: UsageSummary = {
  generatedAt: '',
  workspacePath: null,
  days: 0,
  lifetime: { ...EMPTY_USAGE_TOTALS, activeDays: 0, longestTaskMs: null },
  today: { ...EMPTY_USAGE_TOTALS },
  last7Days: { ...EMPTY_USAGE_TOTALS },
  last30Days: { ...EMPTY_USAGE_TOTALS },
  currentStreakDays: 0,
  longestStreakDays: 0,
  peakDay: null,
  daily: [],
  models: [],
  dailyModels: [],
  previousRange: { days: 0, models: [] },
}

export function joinPromptText(text: string, contextPrefix?: string): string {
  const trimmed = text.trim()
  const prefix = contextPrefix?.trim()
  return prefix ? `${prefix}\n\n${trimmed}` : trimmed
}

export function makeRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export const ACTIVE_SESSION_STORAGE_KEY = 'coca:web:activeSession'

export interface ReplayChannel<T> {
  emit(payload: T): void
  subscribe(listener: (payload: T) => void): () => void
  clear(): void
}

export function createReplayChannel<T>(): ReplayChannel<T> {
  const listeners = new Set<(payload: T) => void>()
  let undelivered: T | null = null
  return {
    emit(payload) {
      if (listeners.size === 0) {
        undelivered = payload
        return
      }
      undelivered = null
      for (const listener of [...listeners]) listener(payload)
    },
    subscribe(listener) {
      listeners.add(listener)
      const pending = undelivered
      if (pending !== null) {
        queueMicrotask(() => {
          // Keep `undelivered` until a newer emit so every early subscriber receives SessionReady.
          if (listeners.has(listener) && undelivered === pending) listener(pending)
        })
      }
      return () => void listeners.delete(listener)
    },
    clear() {
      listeners.clear()
      undelivered = null
    },
  }
}

export interface KeyedReplayChannel<T> {
  emit(item: T, pendingKey?: { key: string; persist: boolean }): void
  subscribe(listener: (item: T) => void): () => void
  clearPending(): void
  clear(): void
}

export function createKeyedReplayChannel<T>(): KeyedReplayChannel<T> {
  const listeners = new Set<(item: T) => void>()
  const pending = new Map<string, T>()
  let disposed = false
  return {
    emit(item, pendingKey) {
      if (disposed) return
      if (pendingKey) {
        if (pendingKey.persist) pending.set(pendingKey.key, item)
        else pending.delete(pendingKey.key)
      }
      for (const listener of [...listeners]) listener(item)
    },
    subscribe(listener) {
      listeners.add(listener)
      if (pending.size > 0) {
        const snapshot = [...pending.entries()]
        queueMicrotask(() => {
          if (disposed || !listeners.has(listener)) return
          for (const [key, item] of snapshot) {
            if (pending.get(key) === item) listener(item)
          }
        })
      }
      return () => void listeners.delete(listener)
    },
    clearPending() {
      pending.clear()
    },
    clear() {
      disposed = true
      listeners.clear()
      pending.clear()
    },
  }
}

export function readStoredActiveSession(): string | null {
  try {
    return typeof sessionStorage !== 'undefined'
      ? sessionStorage.getItem(ACTIVE_SESSION_STORAGE_KEY)
      : null
  } catch {
    return null
  }
}

export function writeStoredActiveSession(sessionPath: string | null): void {
  try {
    if (typeof sessionStorage === 'undefined') return
    if (sessionPath) sessionStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, sessionPath)
    else sessionStorage.removeItem(ACTIVE_SESSION_STORAGE_KEY)
  } catch {
    /* storage unavailable */
  }
}

export function parseConversationPath(sessionPath: string): number {
  const id = parseDurableConversationId(sessionPath)
  if (id === null) throw new Error('Only durable sessions are supported in Web mode')
  return id
}
