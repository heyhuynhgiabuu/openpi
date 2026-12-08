import type { Message, SystemMessage } from '../types/session'
import type { SessionEvent } from './ipc'
import { numeric, parseUsage } from './usageParse'

export type CompactionEndEvent = {
  reason?: string
  aborted?: boolean
  willRetry?: boolean
  errorMessage?: string
  result?: {
    tokensBefore?: unknown
    summary?: string
    firstKeptEntryId?: string
    details?: {
      readFiles?: string[]
      modifiedFiles?: string[]
    }
  }
}

export function contentToText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part: unknown) => (part as { type?: string }).type === 'text')
    .map((part: unknown) => (part as { text?: string }).text ?? '')
    .join('')
}

export function resultText(result: unknown): string {
  return (
    (result as { content?: Array<{ type: string; text?: string }> } | undefined)?.content
      ?.filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('') ?? ''
  )
}

export function formatCompactionEndText(event: CompactionEndEvent): string {
  if (event.aborted) return 'Context compaction aborted'

  if (event.errorMessage) {
    return event.willRetry
      ? `Context compaction failed — will retry: ${event.errorMessage}`
      : `Context compaction failed — ${event.errorMessage}`
  }

  const tokensBefore = numeric(event.result?.tokensBefore)
  const prefix =
    event.reason === 'manual'
      ? 'Manually compacted'
      : event.reason === 'overflow'
        ? 'Compacted on overflow'
        : 'Compacted'

  if (tokensBefore > 0) {
    return `${prefix} from ${tokensBefore.toLocaleString()} tokens`
  }

  return 'Context compacted'
}

export function usageToMessageMetrics(usage: unknown) {
  const parsed = parseUsage(usage)
  return {
    inputTokens: parsed.input,
    outputTokens: parsed.output,
    cacheReadTokens: parsed.cacheRead,
    cacheWriteTokens: parsed.cacheWrite,
    totalTokens: parsed.total,
    cost: parsed.cost || undefined,
  }
}

export function durationFrom(startMs?: number | null, endMs?: number): number | undefined {
  if (!startMs || !endMs || endMs <= startMs) return undefined
  return endMs - startMs
}

/** Handles compaction, auto-retry, and extension error system events. Returns null if unhandled. */
export function applyLifecycleSystemEvent(
  messages: Message[],
  event: SessionEvent
): Message[] | null {
  switch (event.type) {
    case 'compaction_start': {
      const sys: SystemMessage = {
        id: `compact-${Date.now()}`,
        role: 'system',
        kind: 'compaction',
        text: 'Compacting context…',
        done: false,
      }
      return [...messages, sys]
    }

    case 'compaction_end': {
      const e = event as CompactionEndEvent
      const next = [...messages]
      const idx = [...next]
        .reverse()
        .findIndex(
          (m) =>
            m.role === 'system' &&
            (m as SystemMessage).kind === 'compaction' &&
            !(m as SystemMessage).done
        )
      const text = formatCompactionEndText(e)
      const compactionData: Partial<SystemMessage> = {
        text,
        done: true,
        tokensBefore: numeric(e.result?.tokensBefore),
        reason: (e.reason as SystemMessage['reason']) ?? undefined,
        summary: e.result?.summary ?? undefined,
        readFiles: e.result?.details?.readFiles ?? undefined,
        modifiedFiles: e.result?.details?.modifiedFiles ?? undefined,
      }
      if (idx !== -1) {
        const realIdx = next.length - 1 - idx
        next[realIdx] = { ...(next[realIdx] as SystemMessage), ...compactionData }
      } else {
        next.push({
          id: `compact-end-${Date.now()}`,
          role: 'system',
          kind: 'compaction',
          ...compactionData,
        } as SystemMessage)
      }
      return next
    }

    case 'auto_retry_start': {
      const e = event as {
        attempt?: number
        maxAttempts?: number
        delayMs?: number
        errorMessage?: string
      }
      const sys: SystemMessage = {
        id: `retry-${Date.now()}`,
        role: 'system',
        kind: 'retry',
        text: `Auto-retry ${e.attempt ?? 1}/${e.maxAttempts ?? '?'} — ${e.errorMessage ?? 'error'}`,
        done: false,
      }
      return [...messages, sys]
    }

    case 'auto_retry_end': {
      const e = event as { success?: boolean; attempt?: number; finalError?: string }
      const next = [...messages]
      const idx = [...next]
        .reverse()
        .findIndex(
          (m) =>
            m.role === 'system' &&
            (m as SystemMessage).kind === 'retry' &&
            !(m as SystemMessage).done
        )
      const text = e.success
        ? `Auto-retry succeeded (attempt ${e.attempt ?? '?'})`
        : `Auto-retry failed — ${e.finalError ?? 'unknown error'}`
      if (idx !== -1) {
        const realIdx = next.length - 1 - idx
        next[realIdx] = { ...(next[realIdx] as SystemMessage), text, done: true }
      } else {
        next.push({
          id: `retry-end-${Date.now()}`,
          role: 'system',
          kind: 'retry',
          text,
          done: true,
        })
      }
      return next
    }

    case 'extension_error': {
      const e = event as { extensionPath?: string; error?: string }
      const sys: SystemMessage = {
        id: `ext-err-${Date.now()}`,
        role: 'system',
        kind: 'extension',
        text: `Extension issue: ${e.extensionPath ?? 'unknown'} — ${e.error ?? 'error'}`,
        done: true,
      }
      return [...messages, sys]
    }

    default:
      return null
  }
}
