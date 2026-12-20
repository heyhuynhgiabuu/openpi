import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { createRegistry, Harness, MemoryStorage, UsageDoc } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { conversationIdOf } from '../electron/pi/durable/ids'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { sumUsageLedger } from '../electron/pi/durable/stats'
import { collectOwnedConversationIds } from '../electron/pi/durable/subagentOwnership'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('statsForConversation — subagent usage rollup & efficiency telemetry', () => {
  it('aggregates foreground + background subagent UsageDocs, excludes unrelated roots, and preserves lifetime turns across compaction', async () => {
    const dir = makeTempDir('openpi-stats-agg-')
    const ws = path.join(dir, 'ws')
    const agentDir = path.join(dir, 'agent')
    fs.mkdirSync(ws, { recursive: true })
    fs.mkdirSync(agentDir, { recursive: true })
    fs.writeFileSync(path.join(agentDir, 'AGENTS.md'), 'Always verify with tests.\n')
    const faux = fauxProvider({
      models: [
        {
          id: 'priced-faux',
          cost: { input: 100, output: 200, cacheRead: 10, cacheWrite: 20 },
        },
      ],
    })
    let root1Step = 0
    faux.setResponses(
      Array.from({ length: 12 }, () => (context) => {
        const text = JSON.stringify(context.messages)
        const isRoot1 = text.includes('run both subagents')
        if (!isRoot1 && text.includes('fg task')) {
          return fauxAssistantMessage([fauxText('fg answer with measurable tokens')])
        }
        if (!isRoot1 && text.includes('bg task')) {
          return fauxAssistantMessage([fauxText('bg answer with measurable tokens')])
        }
        if (text.includes('separate root')) {
          return fauxAssistantMessage([fauxText('root2 isolated reply')])
        }
        if (text.includes('[Background subagent "bg-worker" completed]')) {
          return fauxAssistantMessage([fauxText('wakeup noted')])
        }
        if (isRoot1) {
          root1Step += 1
          if (root1Step === 1) {
            return fauxAssistantMessage(
              [fauxToolCall('subagent', { task: 'fg task' }, { id: 'fg-1' })],
              { stopReason: 'toolUse' }
            )
          }
          if (root1Step === 2) {
            return fauxAssistantMessage(
              [fauxToolCall('tool_search', { query: 'subagent' }, { id: 'ts-bg' })],
              { stopReason: 'toolUse' }
            )
          }
          if (root1Step === 3) {
            return fauxAssistantMessage(
              [
                fauxToolCall(
                  'subagent_spawn',
                  { name: 'bg-worker', task: 'bg task' },
                  { id: 'bg-1' }
                ),
              ],
              { stopReason: 'toolUse' }
            )
          }
          return fauxAssistantMessage([fauxText('root1 done')])
        }
        return fauxAssistantMessage([fauxText('compacted summary')])
      })
    )

    const models = createModels()
    models.setProvider(faux.provider)
    const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }
    const storage = new MemoryStorage()

    const harness = await openMultiDurableHarness({
      storage,
      models,
      userAgentDir: agentDir,
      useLocalDaemon: false,
      codemode: false,
      subagents: true,
    })

    try {
      const root1 = await harness.createConversation({ cwd: ws, model: modelRef })
      const root2 = await harness.createConversation({ cwd: ws, model: modelRef })

      await harness.prompt(root1.conversationId, 'run both subagents', 'req-r1')
      // Wait for background subagent + parent completion wakeup to settle cleanly.
      await vi.waitFor(
        async () => {
          const s = await harness.stats(root1.conversationId)
          expect(s.subagentCount).toBe(2)
          expect(s.subagentTokens).toBeGreaterThan(0)
          expect(s.turns).toBe(5)
        },
        { timeout: 3_000 }
      )

      await harness.prompt(root2.conversationId, 'separate root', 'req-r2')

      // Verify exact arithmetic against raw UsageDocs in storage (root1 + 2 children, excluding root2).
      const childIds = await collectOwnedConversationIds(
        storage,
        conversationIdOf(root1.conversationId),
        BACKGROUND_CONTEXT
      )
      expect(childIds).toHaveLength(2)

      const beforeCompact = await harness.stats(root1.conversationId)
      const reader = await Harness.open(
        storage,
        { models, registry: createRegistry(), readOnly: true },
        BACKGROUND_CONTEXT
      )
      const root1Raw = sumUsageLedger(
        await reader.snapshot(UsageDoc, conversationIdOf(root1.conversationId), BACKGROUND_CONTEXT)
      )
      let expectedSubInput = 0
      let expectedSubOutput = 0
      let expectedSubCacheRead = 0
      let expectedSubCost = 0
      for (const cid of childIds) {
        const u = sumUsageLedger(await reader.snapshot(UsageDoc, cid, BACKGROUND_CONTEXT))
        expectedSubInput += u.input
        expectedSubOutput += u.output
        expectedSubCacheRead += u.cacheRead
        expectedSubCost += u.cost
      }

      expect(beforeCompact.subagentCount).toBe(2)
      expect(beforeCompact.subagentTokens).toBe(expectedSubInput + expectedSubOutput)
      expect(beforeCompact.subagentTokens).toBeGreaterThan(0)
      expect(beforeCompact.subagentCost).toBeCloseTo(expectedSubCost, 8)
      expect(beforeCompact.inputTokens).toBe(root1Raw.input + expectedSubInput)
      expect(beforeCompact.outputTokens).toBe(root1Raw.output + expectedSubOutput)
      expect(beforeCompact.cacheReadTokens).toBe(root1Raw.cacheRead + expectedSubCacheRead)
      expect(beforeCompact.cost).toBeCloseTo(root1Raw.cost + expectedSubCost, 8)
      expect(beforeCompact.turns).toBe(5)
      expect(beforeCompact.toolCalls).toBe(3)
      expect(beforeCompact.toolCallsPerTurn).toBeCloseTo(0.6, 5)
      expect(beforeCompact.systemPromptChars).toBeGreaterThan(0)
      expect(beforeCompact.declaredToolCount).toBeGreaterThan(0)

      // Compact Root 1 and confirm lifetime turns/toolCalls are NOT reset by compaction.
      await harness.compact(root1.conversationId)
      const afterCompact = await harness.stats(root1.conversationId)
      expect(afterCompact.turns).toBe(5)
      expect(afterCompact.toolCalls).toBe(3)

      // Root 2 stats stay isolated (zero subagents, only its own usage).
      const root2Raw = sumUsageLedger(
        await reader.snapshot(UsageDoc, conversationIdOf(root2.conversationId), BACKGROUND_CONTEXT)
      )
      const root2Stats = await harness.stats(root2.conversationId)
      expect(root2Stats.subagentCount).toBe(0)
      expect(root2Stats.inputTokens).toBe(root2Raw.input)
      expect(root2Stats.outputTokens).toBe(root2Raw.output)
      await reader.close(BACKGROUND_CONTEXT)
    } finally {
      await harness.close()
    }
  })
})
