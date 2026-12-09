import { describe, expect, it } from 'vitest'
import {
  conversationViewToMessages,
  extractViewDerivedState,
  parseDurableConversationId,
} from '../src/lib/conversationViewAdapter'
import type { OpenPiConversationEntry, OpenPiConversationView } from '../src/lib/ipc'

function makeView(overrides: Partial<OpenPiConversationView> = {}): OpenPiConversationView {
  return {
    conversationId: 7,
    sessionId: 'durable-7',
    sessionName: 'Test Session',
    cwd: '/tmp/project',
    status: 'idle',
    model: { provider: 'anthropic', modelId: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
    thinkingLevel: 'medium',
    entries: [],
    hasMoreBefore: false,
    beforeEntryId: null,
    live: { tools: [], nestedTools: [], compactions: [] },
    queue: { steering: [], followUp: [] },
    subagents: [],
    ...overrides,
  }
}

function makeEntry(
  id: number,
  role: OpenPiConversationEntry['role'],
  extra: Partial<OpenPiConversationEntry> = {}
): OpenPiConversationEntry {
  return { id, kind: role, role, timestamp: 1000 + id, content: '', ...extra }
}

describe('parseDurableConversationId', () => {
  it('parses valid durable:// URIs and rejects invalid ones', () => {
    expect(parseDurableConversationId('durable://42')).toBe(42)
    expect(parseDurableConversationId('durable://1')).toBe(1)
    expect(parseDurableConversationId('durable://0')).toBeNull()
    expect(parseDurableConversationId('durable://-5')).toBeNull()
    expect(parseDurableConversationId('/Users/me/.pi/sessions/a.jsonl')).toBeNull()
    expect(parseDurableConversationId(null)).toBeNull()
    expect(parseDurableConversationId(undefined)).toBeNull()
  })
})

describe('conversationViewToMessages', () => {
  it('projects user, assistant, cross-page toolResult, orphan toolResult, bash, compaction, and skips system/custom', () => {
    const older: OpenPiConversationEntry[] = [
      makeEntry(1, 'user', { content: [{ type: 'text', text: 'Run check' }] }),
      makeEntry(2, 'assistant', {
        model: 'claude-sonnet-4-6',
        content: [
          { type: 'thinking', thinking: 'Let me inspect.' },
          { type: 'text', text: 'Checking now.' },
          { type: 'toolCall', id: 'tc-1', name: 'read', arguments: { path: 'a.ts' } },
        ],
        usage: { input: 10, output: 20, cacheRead: 5, cacheWrite: 2, totalTokens: 37, cost: 0.001 },
      }),
    ]

    const view = makeView({
      entries: [
        older[1],
        makeEntry(3, 'toolResult', {
          toolCallId: 'tc-1',
          toolName: 'read',
          content: [{ type: 'text', text: 'file contents' }],
          isError: false,
          details: { lines: 12 },
        }),
        makeEntry(4, 'toolResult', {
          toolCallId: 'orphan-1',
          toolName: 'bash',
          content: [{ type: 'text', text: 'orphan output' }],
          isError: true,
          details: { exitCode: 2 },
        }),
        makeEntry(5, 'bash', {
          bash: { command: 'ls', output: 'a.ts', exitCode: 0, cancelled: false },
        }),
        makeEntry(6, 'bash', {
          bash: { command: 'false', output: 'boom', exitCode: 1, cancelled: false },
        }),
        makeEntry(7, 'compaction', { compactionSummary: 'Earlier turns summarized.' }),
        makeEntry(8, 'system', { content: 'hidden' }),
        makeEntry(9, 'custom', { content: { foo: 1 } }),
      ],
    })

    const messages = conversationViewToMessages(view, older)
    expect(messages).toHaveLength(6)
    expect(messages[0]).toMatchObject({ id: '1', role: 'user', text: 'Run check' })
    expect(messages[1]).toMatchObject({
      id: '2',
      role: 'assistant',
      text: 'Checking now.',
      thinking: 'Let me inspect.',
      modelName: 'claude-sonnet-4-6',
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 5,
      cacheWriteTokens: 2,
      totalTokens: 37,
      cost: 0.001,
    })
    if (messages[1].role === 'assistant') {
      expect(messages[1].toolCards).toEqual([
        {
          toolCallId: 'tc-1',
          toolName: 'read',
          args: { path: 'a.ts' },
          output: 'file contents',
          isError: false,
          streaming: false,
          details: { lines: 12 },
        },
      ])
    }
    expect(messages[2]).toMatchObject({
      id: '4',
      role: 'assistant',
      toolCards: [
        {
          toolCallId: 'orphan-1',
          toolName: 'bash',
          output: 'orphan output',
          isError: true,
          details: { exitCode: 2 },
        },
      ],
    })
    expect(messages[3]).toMatchObject({
      id: '5',
      role: 'assistant',
      toolCards: [
        {
          toolCallId: 'bash-5',
          toolName: 'bash',
          args: { command: 'ls' },
          output: 'a.ts',
          isError: false,
        },
      ],
    })
    expect(messages[4]).toMatchObject({
      id: '6',
      role: 'assistant',
      toolCards: [
        {
          toolCallId: 'bash-6',
          toolName: 'bash',
          args: { command: 'false' },
          output: 'boom',
          isError: true,
        },
      ],
    })
    expect(messages[5]).toMatchObject({
      id: '7',
      role: 'system',
      kind: 'compaction',
      summary: 'Earlier turns summarized.',
      done: true,
    })
  })

  it('updates committed toolCall cards in-place from live.tools without duplicating live cards', () => {
    const view = makeView({
      status: 'running',
      entries: [
        makeEntry(10, 'assistant', {
          content: [
            { type: 'toolCall', id: 'tc-live', name: 'bash', arguments: { command: 'npm test' } },
          ],
        }),
      ],
      live: {
        tools: [{ callId: 'tc-live', name: 'bash', status: 'running', output: 'running tests...' }],
        nestedTools: [],
        compactions: [],
      },
    })

    const messages = conversationViewToMessages(view)
    expect(messages).toHaveLength(1)
    expect(messages[0].role).toBe('assistant')
    if (messages[0].role === 'assistant') {
      expect(messages[0].toolCards).toHaveLength(1)
      expect(messages[0].toolCards[0]).toMatchObject({
        toolCallId: 'tc-live',
        output: 'running tests...',
        streaming: true,
      })
    }
  })

  it('projects live streamingMessage, unmatched live tools, nestedTools, compactions, retry, and runFailure', () => {
    const view = makeView({
      status: 'running',
      live: {
        streamingMessage: {
          content: [
            { type: 'thinking', thinking: 'Planning...' },
            { type: 'text', text: 'Working on it' },
          ],
          timestamp: 3000,
        },
        tools: [{ callId: 't-unmatched', name: 'grep', status: 'running', output: 'match' }],
        nestedTools: [
          {
            taskId: 2,
            callId: 'nt-1',
            parentCallId: 'tc-parent',
            parentTaskId: 1,
            name: 'read',
            arguments: { path: 'x.ts' },
            status: 'done',
            output: 'ok',
            summary: { isError: false },
          },
        ],
        compactions: [{ taskId: 9, trigger: 'threshold', blocking: true, attempt: 1 }],
        compactionFailure: { taskId: 9, trigger: 'threshold', error: 'token budget exceeded' },
        retry: { at: 4000, attempt: 2, error: 'rate limit' },
        runFailure: { reason: 'provider_error', detail: 'HTTP 500' },
      },
    })

    const messages = conversationViewToMessages(view)
    expect(messages).toHaveLength(5)
    expect(messages[0]).toMatchObject({
      id: 'live-7',
      role: 'assistant',
      text: 'Working on it',
      thinking: 'Planning...',
      modelName: 'Claude Sonnet 4.6',
      streaming: true,
      timestamp: 3000,
    })
    if (messages[0].role === 'assistant') {
      expect(messages[0].toolCards).toHaveLength(2)
      expect(messages[0].toolCards[0]).toMatchObject({ toolCallId: 't-unmatched', streaming: true })
      expect(messages[0].toolCards[1]).toMatchObject({ toolCallId: 'nt-1', streaming: false })
    }
    expect(messages[1]).toMatchObject({
      id: 'live-compaction-9',
      role: 'system',
      kind: 'compaction',
      done: false,
    })
    expect(messages[2]).toMatchObject({
      id: 'live-retry-2',
      role: 'system',
      kind: 'retry',
      done: false,
    })
    expect(messages[3]).toMatchObject({
      id: 'live-compaction-failure-7',
      role: 'system',
      kind: 'compaction',
      text: 'Compaction failed: token budget exceeded',
      done: true,
    })
    expect(messages[4]).toMatchObject({
      id: 'live-failure-7',
      role: 'system',
      kind: 'extension',
      text: 'provider_error: HTTP 500',
    })
  })
})

describe('extractViewDerivedState', () => {
  it('returns empty defaults for null view and derives flags for active views', () => {
    expect(extractViewDerivedState(null)).toEqual({
      isStreaming: false,
      steeringQueue: [],
      followUpQueue: [],
      sessionName: null,
      subagents: [],
    })
    const running = makeView({
      status: 'running',
      sessionName: 'Active',
      queue: { steering: ['stop'], followUp: ['next'] },
    })
    expect(extractViewDerivedState(running)).toEqual({
      isStreaming: true,
      steeringQueue: ['stop'],
      followUpQueue: ['next'],
      sessionName: 'Active',
      subagents: [],
    })
    expect(extractViewDerivedState(makeView({ status: 'compacting' })).isStreaming).toBe(true)
    expect(extractViewDerivedState(makeView({ status: 'idle' })).isStreaming).toBe(false)
  })
})
