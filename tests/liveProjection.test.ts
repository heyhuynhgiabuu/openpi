import type { AssistantMessage, ToolResultMessage } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vitest'
import { createLiveProjection } from '../electron/pi/durable/liveProjection'
import type { EntryRecord } from '../electron/pi/durable/types'
import { assistant, conversationId, entryId, schemaFailures, usage } from './helpers/wireEvents'

const LIVE = 'pi.live'
const INBOX = 'pi.inbox'

describe('createLiveProjection', () => {
  it('announces agent_start once when attaching mid-run and does not double-announce', () => {
    const project = createLiveProjection()
    const seed = project({ [LIVE]: { run: { taskId: 1, inputs: [], turns: 0 } } }, [])
    expect(seed.map((e) => e.type)).toEqual(['agent_start'])

    const second = project({ [LIVE]: { run: { taskId: 1, inputs: [], turns: 0 } } }, [])
    expect(second).toEqual([])
  })

  it('streams incremental text deltas and settles cleanly with schema-valid events', () => {
    const project = createLiveProjection()
    expect(project({}, [])).toEqual([])

    const partial1 = assistant('hel')
    const step1 = project(
      {
        [LIVE]: {
          run: { taskId: 1, inputs: [], turns: 0 },
          generation: { attempt: 1, message: partial1 },
        },
      },
      []
    )
    expect(step1.map((e) => e.type)).toEqual([
      'agent_start',
      'turn_start',
      'message_start',
      'message_update',
    ])

    const finalMsg = assistant('hello world')
    const entry: EntryRecord = {
      id: entryId(2),
      conversationId: conversationId(1),
      kind: 'pi.assistant',
      model: [finalMsg],
    }
    const step2 = project({ [LIVE]: {} }, [entry])
    expect(schemaFailures([...step1, ...step2])).toEqual([])
    expect(step2.map((e) => e.type)).toEqual([
      'entry_appended',
      'message_update',
      'message_end',
      'turn_end',
      'agent_end',
      'agent_settled',
    ])
    expect(step2[1]).toMatchObject({
      assistantMessageEvent: { type: 'text_delta', delta: 'lo world' },
    })
  })

  it('synthesizes tool_execution_start with args for policy-blocked tools that settle immediately', () => {
    const project = createLiveProjection()
    project({}, [])

    const toolCallMsg: AssistantMessage = {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'tc-1', name: 'bash', arguments: { command: 'rm -rf /' } }],
      api: 'faux',
      provider: 'faux',
      model: 'faux-1',
      usage,
      stopReason: 'toolUse',
      timestamp: 1_000,
    }
    const toolResult: ToolResultMessage = {
      role: 'toolResult',
      toolCallId: 'tc-1',
      toolName: 'bash',
      content: [{ type: 'text', text: 'Blocked by policy' }],
      isError: true,
      timestamp: 1_001,
    }
    const entries: EntryRecord[] = [
      {
        id: entryId(1),
        conversationId: conversationId(1),
        kind: 'pi.assistant',
        model: [toolCallMsg],
      },
      {
        id: entryId(2),
        conversationId: conversationId(1),
        kind: 'pi.toolResult',
        model: [toolResult],
      },
    ]

    const events = project({ [LIVE]: { run: { taskId: 1, inputs: [], turns: 0 } } }, entries)
    expect(schemaFailures(events)).toEqual([])
    const start = events.find((e) => e.type === 'tool_execution_start')
    const end = events.find((e) => e.type === 'tool_execution_end')
    expect(start).toMatchObject({
      toolCallId: 'tc-1',
      toolName: 'bash',
      args: { command: 'rm -rf /' },
    })
    expect(end).toMatchObject({ toolCallId: 'tc-1', toolName: 'bash', isError: true })
  })

  it('emits queue_update from InboxDoc and delays agent_settled while follow-ups are pending', () => {
    const project = createLiveProjection()
    project({}, [])

    const running = project(
      {
        [LIVE]: { run: { taskId: 1, inputs: [], turns: 0 } },
        [INBOX]: { items: [{ id: 10, mode: 'followUp', content: 'next prompt' }] },
      },
      []
    )
    expect(running.find((e) => e.type === 'queue_update')).toEqual({
      type: 'queue_update',
      steering: [],
      followUp: ['next prompt'],
    })

    const endedWithQueue = project(
      {
        [LIVE]: {},
        [INBOX]: { items: [{ id: 10, mode: 'followUp', content: 'next prompt' }] },
      },
      []
    )
    expect(endedWithQueue.map((e) => e.type)).toEqual(['agent_end'])
  })

  it('preserves parentToolCallId and details on nested tool slots', () => {
    const project = createLiveProjection()
    project({}, [])

    const events = project(
      {
        [LIVE]: {
          run: { taskId: 1, inputs: [], turns: 0 },
          nestedTools: [
            {
              callId: 'parent-1/sub',
              parentCallId: 'parent-1',
              parentTaskId: 7,
              taskId: 8,
              name: 'read',
              status: 'running',
              arguments: { path: 'a.txt' },
              output: 'chunk',
              details: { bytes: 5 },
            },
          ],
        },
      },
      []
    )
    expect(schemaFailures(events)).toEqual([])
    expect(events.find((e) => e.type === 'tool_execution_start')).toMatchObject({
      toolCallId: 'parent-1/sub',
      parentToolCallId: 'parent-1',
      parentTaskId: 7,
      args: { path: 'a.txt' },
    })
    expect(events.find((e) => e.type === 'tool_execution_update')).toMatchObject({
      toolCallId: 'parent-1/sub',
      parentToolCallId: 'parent-1',
      details: { bytes: 5 },
    })

    // Removing the nested slot when parent settles must still close the card.
    const closed = project(
      { [LIVE]: { run: { taskId: 1, inputs: [], turns: 0 }, nestedTools: [] } },
      []
    )
    expect(closed.find((e) => e.type === 'tool_execution_end')).toMatchObject({
      toolCallId: 'parent-1/sub',
      parentToolCallId: 'parent-1',
      parentTaskId: 7,
    })
  })

  it('resets streaming state after a mid-stream abort so the next run streams cleanly', () => {
    const project = createLiveProjection()
    project({}, [])

    project(
      {
        [LIVE]: {
          run: { taskId: 1, inputs: [], turns: 0 },
          generation: { attempt: 1, message: assistant('partial') },
        },
      },
      []
    )
    const aborted = project({ [LIVE]: { runFailure: { taskId: 1, reason: 'aborted' } } }, [])
    expect(aborted.find((e) => e.type === 'agent_settled')).toEqual({
      type: 'agent_settled',
      aborted: true,
    })

    const nextRun = project(
      {
        [LIVE]: {
          run: { taskId: 2, inputs: [], turns: 0 },
          generation: { attempt: 1, message: assistant('fresh') },
        },
      },
      []
    )
    expect(nextRun.map((e) => e.type)).toEqual([
      'agent_start',
      'turn_start',
      'message_start',
      'message_update',
    ])
    expect(nextRun[3]).toMatchObject({
      assistantMessageEvent: { type: 'text_delta', delta: 'fresh' },
    })
  })

  it('emits auto_retry_end with success: false when retries exhaust into runFailure', () => {
    const project = createLiveProjection()
    project({}, [])

    const retryStart = project(
      {
        [LIVE]: {
          run: { taskId: 1, inputs: [], turns: 0 },
          generation: { attempt: 2, retry: { at: Date.now() + 500, error: 'rate limit' } },
        },
      },
      []
    )
    expect(retryStart.find((e) => e.type === 'auto_retry_start')).toMatchObject({ attempt: 2 })

    const failed = project(
      { [LIVE]: { runFailure: { taskId: 1, reason: 'model_error', detail: '429 exhausted' } } },
      []
    )
    expect(failed.find((e) => e.type === 'auto_retry_end')).toMatchObject({
      success: false,
      attempt: 2,
      finalError: '429 exhausted',
    })
  })

  it('defers compaction_end when a non-blocking compaction queues its write in InboxDoc', () => {
    const project = createLiveProjection()
    project({}, [])

    const started = project({ [LIVE]: { compactions: [{ taskId: 5, trigger: 'threshold' }] } }, [])
    expect(started.map((e) => e.type)).toEqual(['compaction_start'])

    const queued = project(
      {
        [LIVE]: { compactions: [] },
        [INBOX]: { items: [{ id: 20, mode: 'write', entry: { kind: 'pi.compaction' } }] },
      },
      []
    )
    expect(queued.filter((e) => e.type === 'compaction_end')).toEqual([])

    const committed = project({ [LIVE]: {}, [INBOX]: { items: [] } }, [
      {
        id: entryId(9),
        conversationId: conversationId(1),
        kind: 'pi.compaction',
        model: [{ role: 'user', content: 'COMPACT SUMMARY', timestamp: 1_000 }],
      },
    ])
    expect(committed.find((e) => e.type === 'compaction_end')).toMatchObject({
      reason: 'threshold',
      result: { summary: 'COMPACT SUMMARY' },
    })
  })

  it('emits agent_settled if queued inbox items are withdrawn after a run ends', () => {
    const project = createLiveProjection()
    project({}, [])

    project(
      {
        [LIVE]: { run: { taskId: 1, inputs: [], turns: 0 } },
        [INBOX]: { items: [{ id: 10, mode: 'followUp', content: 'later' }] },
      },
      []
    )
    const ended = project(
      { [LIVE]: {}, [INBOX]: { items: [{ id: 10, mode: 'followUp', content: 'later' }] } },
      []
    )
    expect(ended.map((e) => e.type)).toEqual(['agent_end'])

    const withdrawn = project({ [LIVE]: {}, [INBOX]: { items: [] } }, [])
    expect(withdrawn.find((e) => e.type === 'agent_settled')).toEqual({
      type: 'agent_settled',
      aborted: false,
    })
  })
})
