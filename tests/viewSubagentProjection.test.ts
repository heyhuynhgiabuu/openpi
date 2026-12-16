import { describe, expect, it } from 'vitest'
import { conversationIdOf, taskIdOf } from '../electron/pi/durable/ids'
import { projectSubagents } from '../electron/pi/durable/viewSubagentProjection'
import type { OpenPiConversationEntry } from '../src/lib/ipc'

describe('projectSubagents reconciliation and legacy compatibility', () => {
  it('reconciles stale running foreground runs absent from TaskGraph to aborted and supports legacy subagent_run entries', () => {
    const entries: OpenPiConversationEntry[] = [
      {
        id: 10,
        kind: 'pi.assistant',
        timestamp: 1_000,
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'legacy-1',
            name: 'subagent_run',
            arguments: { preset: 'scout', task: 'Check legacy transcript' },
          },
        ],
      },
      {
        id: 11,
        kind: 'pi.toolResult',
        timestamp: 2_000,
        role: 'toolResult',
        toolCallId: 'legacy-1',
        toolName: 'subagent_run',
        content: 'done',
        details: { conversationId: 888 },
      },
    ]

    const projected = projectSubagents(
      1,
      { tasks: {} },
      {
        agents: {},
        foregroundRuns: {
          '55': {
            taskId: taskIdOf(55),
            conversationId: conversationIdOf(777),
            preset: 'reviewer',
            taskPreview: 'Aborted mid-run',
            status: 'running',
            startedAt: 1_500,
          },
        },
      },
      entries
    )

    const ghost = projected.find((n) => n.childConversationIds[0] === 777)
    expect(ghost?.status).toBe('aborted')
    expect(ghost?.preset).toBe('reviewer')

    const legacy = projected.find((n) => n.childConversationIds[0] === 888)
    expect(legacy?.status).toBe('completed')
    expect(legacy?.preset).toBe('scout')
    expect(legacy?.taskPreview).toBe('Check legacy transcript')
  })
})
