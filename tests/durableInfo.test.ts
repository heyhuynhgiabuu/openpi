import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { describe, expect, it } from 'vitest'
import { contextFill, sessionInfoMessage, statsMessage } from '../electron/pi/durableInfo'
import { computeStats } from '../electron/pi/durable/stats'
import { countLifetimeTurnsAndTools } from '../electron/pi/durable/statsMetrics'
import { collectOwnedConversationIds } from '../electron/pi/durable/subagentOwnership'
import { wrapSummary } from '../electron/pi/durable/text'
import type { Message } from '@earendil-works/pi-ai'
import type { Storage } from '@earendil-works/pi-durable'
import type { EntryRecord } from '../electron/pi/durable/types'
import { conversationId, entryId } from './helpers/wireEvents'

/**
 * Phase 8.3i: the pure parts behind get_stats / get_session_info on a durable session.
 */

const model = { id: 'm', name: 'M', provider: 'p', reasoning: false, contextWindow: 1000 }
const identity = { sessionId: 'sess', sessionFile: '/s.jsonl' }
const stats = {
  inputTokens: 1,
  outputTokens: 2,
  cacheReadTokens: 3,
  cacheWriteTokens: 4,
  cost: 0.5,
  messageCount: 6,
  lastAssistantText: null,
  contextTokens: 250,
  sessionName: null,
  firstUserText: null,
}

describe('contextFill', () => {
  it('reports percent, tokens and window once a response has been seen', () => {
    expect(contextFill(model, 250)).toEqual({
      contextUsagePercent: 25,
      contextTokens: 250,
      contextWindow: 1000,
    })
  })

  it.each([
    ['no response yet', model, null],
    ['an unknown model', null, 250],
    ['a model without a context window', { ...model, contextWindow: 0 }, 250],
  ])('is all null for %s', (_name, source, tokens) => {
    expect(contextFill(source, tokens)).toEqual({
      contextUsagePercent: null,
      contextTokens: null,
      contextWindow: null,
    })
  })
})

describe('payloads', () => {
  const source = {
    model,
    identity,
    streaming: true,
    sessionName: 'My session',
    thinkingLevel: 'low',
  }

  it('shapes get_stats like the SDK path, including streaming state', () => {
    expect(statsMessage('r1', source, stats)).toEqual({
      type: 'stats_result',
      requestId: 'r1',
      stats: {
        inputTokens: 1,
        outputTokens: 2,
        cacheReadTokens: 3,
        cacheWriteTokens: 4,
        cost: 0.5,
        contextUsagePercent: 25,
        contextTokens: 250,
        contextWindow: 1000,
        sessionFile: '/s.jsonl',
        sessionId: 'sess',
        isStreaming: true,
      },
    })
  })

  it('shapes get_session_info with the session name and thinking level', () => {
    const message = sessionInfoMessage('r2', source, stats)
    expect(message.info).toMatchObject({
      sessionFile: '/s.jsonl',
      sessionId: 'sess',
      model,
      messageCount: 6,
      contextUsagePercent: 25,
      sessionName: 'My session',
      thinkingLevel: 'low',
    })
  })
})

describe('computeStats', () => {
  const usage = (input: number, cost: number) => ({
    input,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + 1,
    cost: { total: cost },
  })

  it('sums model and tool buckets of the ledger', () => {
    const result = computeStats(
      { models: { 'a/x': usage(10, 0.25), 'a/y': usage(5, 0.25) }, tools: { bash: usage(2, 0) } },
      [],
      3
    )
    expect(result).toMatchObject({ inputTokens: 17, outputTokens: 3, cost: 0.5, messageCount: 3 })
  })

  it('skips a bucket that does not look like usage instead of failing', () => {
    const result = computeStats({ models: { good: usage(4, 0), bad: 'nope' }, tools: {} }, [], 0)
    expect(result.inputTokens).toBe(4)
  })

  it('returns zeros for an empty or malformed ledger', () => {
    expect(computeStats({}, [], 0)).toMatchObject({ inputTokens: 0, cost: 0, contextTokens: null })
    expect(computeStats('garbage', [], 0)).toMatchObject({ inputTokens: 0, cost: 0 })
  })

  it('reports an unknown context fill when the last reply has no usage, instead of throwing', () => {
    const reply = (id: number, usage?: Record<string, number>): EntryRecord => ({
      id: entryId(id),
      conversationId: conversationId(1),
      kind: 'pi.assistant',
      // SAFETY: an imported reply whose usage is missing or partial; the parser must tolerate it.
      model: [{ role: 'assistant', content: [], usage, timestamp: id } as unknown as Message],
    })
    expect(computeStats({}, [reply(1, undefined)], 1).contextTokens).toBeNull()
    expect(computeStats({}, [reply(1, { input: 7, output: 3 })], 1).contextTokens).toBe(10)
  })

  it('takes the first real user message, skipping a compaction summary', () => {
    const user = (id: number, content: string): EntryRecord => ({
      id: entryId(id),
      conversationId: conversationId(1),
      kind: 'pi.user',
      model: [{ role: 'user', content, timestamp: id }],
    })
    const entries = [
      user(1, wrapSummary('earlier work')),
      user(2, '  find the bug  '),
      user(3, 'x'),
    ]
    expect(computeStats({}, entries, 3).firstUserText).toBe('find the bug')
    expect(computeStats({}, [user(1, wrapSummary('only a summary'))], 1).firstUserText).toBeNull()
  })

  it('computes cacheHitRate, subagent rollup, lifetime turns/toolCalls, and SystemEntry replay', () => {
    const withCache = (input: number, output: number, cacheRead: number, cost: number) => ({
      input,
      output,
      cacheRead,
      cacheWrite: 0,
      totalTokens: input + output + cacheRead,
      cost: { total: cost },
    })
    const sys = (
      id: number,
      sections?: Record<string, string | null>,
      toolsAdded?: Array<{ name: string }>,
      toolsRemoved?: string[]
    ): EntryRecord => {
      const msg: {
        role: 'system'
        content: string
        timestamp: number
        sections?: Record<string, string | null>
        toolsAdded?: Array<{ name: string }>
        toolsRemoved?: string[]
      } = { role: 'system', content: '', timestamp: id }
      if (sections) msg.sections = sections
      if (toolsAdded) msg.toolsAdded = toolsAdded
      if (toolsRemoved) msg.toolsRemoved = toolsRemoved
      return {
        id: entryId(id),
        conversationId: conversationId(1),
        kind: 'pi.system',
        // SAFETY: synthetic pi.system entry matching pi-durable's SystemEntry shape for unit testing.
        model: [msg as unknown as Message],
      }
    }
    const asst = (id: number, toolCount: number): EntryRecord => ({
      id: entryId(id),
      conversationId: conversationId(1),
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          content: Array.from({ length: toolCount }, (_, i) => ({
            type: 'toolCall',
            id: `tc-${id}-${i}`,
            name: 'read',
            arguments: {},
          })),
          timestamp: id,
        } as unknown as Message,
      ],
    })

    const activeEntries = [
      sys(1, { context_files: 'abcd', skills: '123456' }, [{ name: 'read' }, { name: 'bash' }]),
      sys(2, { skills: null, memory: 'xy' }, [{ name: 'edit' }], ['bash']),
      asst(3, 1),
    ]
    const lifetimeEntries = [asst(1, 2), asst(2, 1), asst(3, 0)]

    const res = computeStats(
      { models: { root: withCache(20, 10, 60, 0.2) }, tools: {} },
      activeEntries,
      1,
      {
        lifetimeEntries,
        subagentLedgers: [{ models: { child: withCache(10, 5, 10, 0.05) }, tools: {} }],
      }
    )

    expect(res.inputTokens).toBe(30)
    expect(res.outputTokens).toBe(15)
    expect(res.cacheReadTokens).toBe(70)
    expect(res.cost).toBeCloseTo(0.25)
    expect(res.cacheHitRate).toBeCloseTo(70 / 100)
    expect(res.subagentCount).toBe(1)
    expect(res.subagentTokens).toBe(15)
    expect(res.subagentCost).toBeCloseTo(0.05)
    expect(res.turns).toBe(3)
    expect(res.toolCalls).toBe(3)
    expect(res.toolCallsPerTurn).toBe(1)
    expect(res.systemSections).toEqual({ context_files: 4, memory: 2 })
    expect(res.systemPromptChars).toBe(6)
    expect(res.declaredToolCount).toBe(2)
  })

  it('streams lifetime turns/tools past 20 pages and collects >256 owned child conversations', async () => {
    const makeAssistant = (id: number): EntryRecord => ({
      id: entryId(id),
      conversationId: conversationId(1),
      kind: 'pi.assistant',
      // SAFETY: synthetic assistant entry with 1 toolCall for pagination test.
      model: [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: `tc-${id}`, name: 'read', arguments: {} }],
          timestamp: id,
        } as unknown as Message,
      ],
    })
    const metrics = await countLifetimeTurnsAndTools(
      {
        entries: async (_query, _limit, cursor) => {
          const pageIdx = typeof cursor?.page === 'number' ? cursor.page : 0
          return {
            items: [makeAssistant(pageIdx + 1)],
            next: pageIdx < 24 ? { page: pageIdx + 1 } : undefined,
          }
        },
      },
      BACKGROUND_CONTEXT
    )
    expect(metrics.turns).toBe(25)
    expect(metrics.toolCalls).toBe(25)
    expect(metrics.toolCallsPerTurn).toBe(1)

    const storageStub = {
      scanConversations: async (
        query: { ownerConversationId?: ReturnType<typeof conversationId> },
        _limit: number,
        cursor?: { page?: number }
      ) => {
        if (Number(query.ownerConversationId) !== 1) return { items: [], next: undefined }
        const pageIdx = typeof cursor?.page === 'number' ? cursor.page : 0
        if (pageIdx === 0) {
          return {
            items: Array.from({ length: 200 }, (_, i) => ({ id: conversationId(i + 2) })),
            next: { page: 1 },
          }
        }
        return {
          items: Array.from({ length: 100 }, (_, i) => ({ id: conversationId(i + 202) })),
          next: undefined,
        }
      },
    }
    // SAFETY: collectOwnedConversationIds only calls storage.scanConversations.
    const owned = await collectOwnedConversationIds(
      storageStub as unknown as Storage,
      conversationId(1),
      BACKGROUND_CONTEXT
    )
    expect(owned).toHaveLength(300)
  })
})
