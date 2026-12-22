import type { Message, ToolResultMessage } from '@earendil-works/pi-ai'
import type { ParsedNestedToolSlot, ParsedToolSlot } from './liveDocs'

export type WireEvent = Record<string, unknown>

interface TrackedSlot {
  name: string
  output: string
  detailsKey: string
  args: unknown
  parentToolCallId?: string
  parentTaskId?: number
}

function stableKey(value: unknown): string {
  if (value === undefined) return ''
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function toolEnvelope(
  type: string,
  toolCallId: string,
  toolName: string,
  parentToolCallId?: string,
  parentTaskId?: number
): WireEvent {
  const envelope: WireEvent = { type, toolCallId, toolName }
  if (parentToolCallId !== undefined) envelope.parentToolCallId = parentToolCallId
  if (parentTaskId !== undefined) envelope.parentTaskId = parentTaskId
  return envelope
}

/**
 * Look up tool arguments newest-first from assistant messages in the current run.
 * Needed when a policy/review hook blocks a tool before a live slot starts running.
 */
export function findCallArgs(
  messages: readonly Message[],
  toolCallId: string
): Record<string, unknown> {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'assistant') continue
    for (const part of message.content) {
      if (part.type === 'toolCall' && part.id === toolCallId) {
        return part.arguments
      }
    }
  }
  return {}
}

export interface ToolSlotTracker {
  syncModelSlots(
    slots: readonly ParsedToolSlot[] | undefined,
    messages: readonly Message[]
  ): WireEvent[]
  syncNestedSlots(slots: readonly ParsedNestedToolSlot[] | undefined): WireEvent[]
  finishFromResult(message: ToolResultMessage, messages: readonly Message[]): WireEvent[]
  reset(): void
}

export function createToolSlotTracker(): ToolSlotTracker {
  const active = new Map<string, TrackedSlot>()
  const nestedActive = new Map<string, TrackedSlot>()
  const nestedFinished = new Set<string>()
  const faultedModelDone = new Set<string>()

  function emitUpdate(
    callId: string,
    name: string,
    output: string,
    details: unknown,
    args: unknown,
    parentToolCallId?: string,
    parentTaskId?: number
  ): WireEvent {
    const update = toolEnvelope(
      'tool_execution_update',
      callId,
      name,
      parentToolCallId,
      parentTaskId
    )
    update.args = args ?? {}
    update.partialResult = {
      content: output ? [{ type: 'text', text: output }] : [],
      details,
    }
    if (details !== undefined) update.details = details
    return update
  }

  function finishOrphanedNested(liveIds: ReadonlySet<string>, out: WireEvent[]): void {
    for (const [callId, tracked] of nestedActive) {
      if (liveIds.has(callId)) continue
      nestedActive.delete(callId)
      nestedFinished.delete(callId)
      const end = toolEnvelope(
        'tool_execution_end',
        callId,
        tracked.name,
        tracked.parentToolCallId,
        tracked.parentTaskId
      )
      end.result = { content: tracked.output ? [{ type: 'text', text: tracked.output }] : [] }
      end.isError = false
      out.push(end)
    }
  }

  return {
    syncModelSlots(slots, messages) {
      if (!slots || slots.length === 0) return []
      const out: WireEvent[] = []
      for (const slot of slots) {
        const existing = active.get(slot.callId)
        if (!existing && slot.status !== 'done') {
          const args = findCallArgs(messages, slot.callId)
          const start = toolEnvelope('tool_execution_start', slot.callId, slot.name)
          start.args = args
          out.push(start)
          active.set(slot.callId, {
            name: slot.name,
            output: slot.output ?? '',
            detailsKey: stableKey(slot.details),
            args,
          })
          if (slot.output || slot.details !== undefined) {
            out.push(emitUpdate(slot.callId, slot.name, slot.output ?? '', slot.details, args))
          }
          continue
        }
        if (existing && slot.status !== 'done') {
          const nextOutput = slot.output ?? ''
          const nextDetailsKey = stableKey(slot.details)
          if (nextOutput !== existing.output || nextDetailsKey !== existing.detailsKey) {
            existing.output = nextOutput
            existing.detailsKey = nextDetailsKey
            out.push(emitUpdate(slot.callId, slot.name, nextOutput, slot.details, existing.args))
          }
          continue
        }
        // Faulted or orphaned tool call: done with no ToolResultEntry committed.
        if (
          slot.status === 'done' &&
          slot.entry === undefined &&
          !faultedModelDone.has(slot.callId)
        ) {
          faultedModelDone.add(slot.callId)
          if (!existing) {
            const start = toolEnvelope('tool_execution_start', slot.callId, slot.name)
            start.args = findCallArgs(messages, slot.callId)
            out.push(start)
          }
          active.delete(slot.callId)
          const end = toolEnvelope('tool_execution_end', slot.callId, slot.name)
          end.result = { content: [] }
          end.isError = true
          out.push(end)
        }
      }
      return out
    },

    syncNestedSlots(slots) {
      const out: WireEvent[] = []
      const list = slots ?? []
      const liveIds = new Set(list.map((s) => s.callId))
      finishOrphanedNested(liveIds, out)
      for (const id of nestedFinished) {
        if (!liveIds.has(id)) nestedFinished.delete(id)
      }
      for (const slot of list) {
        const existing = nestedActive.get(slot.callId)
        if (!existing && !nestedFinished.has(slot.callId)) {
          const start = toolEnvelope(
            'tool_execution_start',
            slot.callId,
            slot.name,
            slot.parentCallId,
            slot.parentTaskId
          )
          start.args = slot.arguments
          out.push(start)
          nestedActive.set(slot.callId, {
            name: slot.name,
            output: slot.output ?? '',
            detailsKey: stableKey(slot.details),
            args: slot.arguments,
            parentToolCallId: slot.parentCallId,
            parentTaskId: slot.parentTaskId,
          })
          if (slot.output || slot.details !== undefined) {
            out.push(
              emitUpdate(
                slot.callId,
                slot.name,
                slot.output ?? '',
                slot.details,
                slot.arguments,
                slot.parentCallId,
                slot.parentTaskId
              )
            )
          }
        } else if (existing && slot.status !== 'done') {
          const nextOutput = slot.output ?? ''
          const nextDetailsKey = stableKey(slot.details)
          if (nextOutput !== existing.output || nextDetailsKey !== existing.detailsKey) {
            existing.output = nextOutput
            existing.detailsKey = nextDetailsKey
            out.push(
              emitUpdate(
                slot.callId,
                slot.name,
                nextOutput,
                slot.details,
                existing.args,
                slot.parentCallId,
                slot.parentTaskId
              )
            )
          }
        }
        if (slot.status === 'done' && !nestedFinished.has(slot.callId)) {
          nestedFinished.add(slot.callId)
          nestedActive.delete(slot.callId)
          const end = toolEnvelope(
            'tool_execution_end',
            slot.callId,
            slot.name,
            slot.parentCallId,
            slot.parentTaskId
          )
          const text = slot.summary?.error ?? slot.output ?? ''
          end.result = {
            content: text ? [{ type: 'text', text }] : [],
            details: slot.details,
          }
          if (slot.details !== undefined) end.details = slot.details
          end.isError = slot.summary?.isError ?? false
          out.push(end)
        }
      }
      return out
    },

    finishFromResult(message, messages) {
      const out: WireEvent[] = []
      if (!active.has(message.toolCallId)) {
        const start = toolEnvelope('tool_execution_start', message.toolCallId, message.toolName)
        start.args = findCallArgs(messages, message.toolCallId)
        out.push(start)
      }
      active.delete(message.toolCallId)
      faultedModelDone.delete(message.toolCallId)
      const end = toolEnvelope('tool_execution_end', message.toolCallId, message.toolName)
      end.result = { content: message.content, details: message.details }
      if (message.details !== undefined) end.details = message.details
      end.isError = message.isError
      out.push(end)
      return out
    },

    reset() {
      active.clear()
      nestedActive.clear()
      nestedFinished.clear()
      faultedModelDone.clear()
    },
  }
}
