/**
 * pwa/liveViewFormat — formatting helpers for LiveView's durable and legacy feeds.
 */
import type { Message } from '../src/types/session'
import type { SseStatus } from './sse'

export interface LiveEvent {
  key: number
  type: string
  summary: string
  detail?: string
}

export const VISIBLE = [
  'agent_start',
  'agent_end',
  'tool_execution_start',
  'tool_execution_end',
  'queue_update',
]

export const STATUS_LABEL: Record<SseStatus, string> = {
  connecting: 'connecting…',
  connected: 'streaming',
  reconnecting: 'reconnecting…',
  closed: 'offline',
}

export function summarize(
  type: string,
  data: Record<string, unknown>
): { summary: string; detail?: string } {
  if (type === 'agent_start') return { summary: 'Agent started' }
  if (type === 'agent_end') {
    const error = typeof data.finalError === 'string' ? data.finalError : undefined
    return { summary: error ? `Agent failed: ${error}` : 'Agent finished' }
  }
  if (type.startsWith('tool_execution')) {
    const tool = typeof data.toolName === 'string' ? data.toolName : 'tool'
    const args =
      typeof data.args === 'object' && data.args !== null ? JSON.stringify(data.args) : ''
    return {
      summary: `${type === 'tool_execution_start' ? '→' : '✓'} ${tool}`,
      detail: args ? args.slice(0, 140) : undefined,
    }
  }
  if (type === 'queue_update') return { summary: 'Message queue updated' }
  return { summary: type }
}

export function renderMessagePreview(message: Message): {
  label: string
  text: string
  tools: Array<{ id: string; name: string; status: string; preview: string }>
} {
  if (message.role === 'system') {
    return { label: message.kind, text: message.text, tools: [] }
  }
  if (message.role === 'extension') {
    return { label: 'extension', text: message.text, tools: [] }
  }
  return {
    label:
      message.role === 'user' ? 'you' : message.streaming ? 'assistant · streaming' : 'assistant',
    text: message.text,
    tools: message.toolCards.map((card) => ({
      id: card.toolCallId,
      name: card.toolName,
      status: card.streaming ? 'running' : card.isError ? 'error' : 'done',
      preview: card.output.slice(0, 160),
    })),
  }
}
