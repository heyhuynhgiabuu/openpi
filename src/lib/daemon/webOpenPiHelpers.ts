import { z } from 'zod'
import { parseDurableConversationId } from '../conversationViewAdapter'
import type { UsageSummary } from '../ipc'

export const createdConversationSchema = z.object({
  conversationId: z.number().int().positive(),
  sessionPath: z.string().min(1),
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

export function parseConversationPath(sessionPath: string): number {
  const id = parseDurableConversationId(sessionPath)
  if (id === null) throw new Error('Only durable sessions are supported in Web mode')
  return id
}
