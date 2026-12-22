import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { projectEntryRecord } from '../electron/pi/durable/viewEntryProjection'
import { openTestMultiHarness } from './helpers/openTestMultiHarness'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeEnv() {
  const root = mkdtempSync(join(tmpdir(), 'openpi-subagent-wake-'))
  tempDirs.push(root)
  const agentDir = join(root, 'agent')
  const workspace = join(root, 'workspace')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  return { agentDir, workspace }
}

describe('background subagent Option A parent wakeup & multi-turn settlement', () => {
  it('automatically wakes parent on completion, projects settled entry, and handles 2 rapid messages without ReadAfterWrite', async () => {
    const { agentDir, workspace } = makeEnv()
    const faux = fauxProvider()
    let parentStep = 0
    let childStep = 0
    const parentSawWakeTexts: string[] = []

    const router = (context: unknown) => {
      const json = JSON.stringify(context)
      if (!json.includes('run multi-turn worker')) {
        childStep += 1
        return fauxAssistantMessage([fauxText(`child-answer-${childStep}`)], {
          stopReason: 'stop' as const,
        })
      }
      parentStep += 1
      if (json.includes('[Background subagent')) {
        parentSawWakeTexts.push(json)
        return fauxAssistantMessage([fauxText('parent-acknowledged-wake')], {
          stopReason: 'stop' as const,
        })
      }
      if (parentStep === 1) {
        return fauxAssistantMessage(
          [fauxToolCall('tool_search', { query: 'subagent' }, { id: 'ts-w' })],
          { stopReason: 'toolUse' as const }
        )
      }
      if (parentStep === 2) {
        return fauxAssistantMessage(
          [fauxToolCall('subagent_spawn', { name: 'notifier', task: 'step 1' }, { id: 'w1' })],
          { stopReason: 'toolUse' as const }
        )
      }
      if (parentStep === 3) {
        // Send two rapid follow-up messages in one tool round to verify multi-turn settlement.
        return fauxAssistantMessage(
          [
            fauxToolCall(
              'subagent_message',
              { name: 'notifier', message: 'step 2', mode: 'followUp' },
              { id: 'w2' }
            ),
            fauxToolCall(
              'subagent_message',
              { name: 'notifier', message: 'step 3', mode: 'followUp' },
              { id: 'w3' }
            ),
          ],
          { stopReason: 'toolUse' as const }
        )
      }
      return fauxAssistantMessage([fauxText('parent-initial-done')], {
        stopReason: 'stop' as const,
      })
    }
    faux.setResponses(Array.from({ length: 20 }, () => router))

    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      cwd: workspace,
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      isWorkspaceTrusted: () => true,
      codemode: false,
    })
    const meta = {
      sessionId: `durable-${conversationId}`,
      sessionName: null,
      cwd: workspace,
      model: null,
      thinkingLevel: null,
    }
    try {
      const result = await harness.prompt(conversationId, 'run multi-turn worker')
      expect(result.status).toBe('done')
      await harness.waitIdle()

      await expect
        .poll(
          async () => {
            const snap = await harness.getConversationSnapshot(conversationId, meta)
            return snap.entries.filter((e) => e.kind === 'openpi.subagent.settled').length
          },
          { timeout: 5_000 }
        )
        .toBeGreaterThanOrEqual(3)

      const snap = await harness.getConversationSnapshot(conversationId, meta)
      const settledEntries = snap.entries.filter((e) => e.kind === 'openpi.subagent.settled')
      expect(settledEntries.length).toBeGreaterThanOrEqual(3)
      expect(settledEntries.every((e) => e.role === 'user')).toBe(true)
      // Parent must have been woken automatically with the subagent's result.
      expect(parentSawWakeTexts.length).toBeGreaterThanOrEqual(1)
      expect(parentSawWakeTexts.some((t) => t.includes('child-answer-1'))).toBe(true)

      // Legacy model-less `openpi.subagent.settled` entry also renders (never silently dropped).
      const raw = settledEntries[0]
      const projected = projectEntryRecord({
        id: 1 as never,
        conversationId: 1 as never,
        kind: raw.kind,
        data: { name: 'notifier', status: 'done', answerPreview: 'child-answer-1' },
        timestamp: Date.now(),
      } as never)
      expect(projected).not.toBeNull()
      expect(projected?.role).toBe('custom')
    } finally {
      await harness.close()
    }
  })
})
