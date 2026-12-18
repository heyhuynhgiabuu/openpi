import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  type TranscriptContext,
} from '@earendil-works/pi-ai'
import { createRegistry, Harness } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { conversationIdOf } from '../electron/pi/durable/ids'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { applyOrchestratorPhaseInTx, OrchestratorDoc } from '../electron/pi/durable/orchestratorDoc'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'

const dirs: string[] = []

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop()
    if (d) rmSync(d, { recursive: true, force: true })
  }
})

describe('Orchestrator post-abort deferred modelTools reconciliation', () => {
  it('reconciles execute-shaped modelTools on next prompt when a run aborts after enter_plan_mode commit', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'openpi-orch-abort-'))
    dirs.push(root)
    const cwd = path.join(root, 'ws')
    const dbPath = path.join(root, 'openpi.sqlite')
    mkdirSync(cwd, { recursive: true })

    const makeModels = () => {
      const models = createModels()
      const faux = fauxProvider({
        provider: 'anthropic',
        models: [
          { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', reasoning: true },
          { id: 'claude-fable-5', name: 'Claude Fable 5', reasoning: true },
        ],
      })
      models.setProvider(faux.provider)
      return { models, faux }
    }

    let id = 0
    const u1 = await openUnifiedDatabase(dbPath)
    try {
      const { models } = makeModels()
      const initial = await openMultiDurableHarness({
        storage: u1.storage,
        models,
        useLocalDaemon: false,
        sandbox: 'off',
        codemode: false,
        subagents: false,
        policy: false,
      })
      try {
        const created = await initial.createConversation({
          cwd,
          model: { provider: 'anthropic', modelId: 'claude-opus-5-5' },
        })
        id = created.conversationId
        await initial.setOrchestrator(id, {
          enabled: true,
          planner: { provider: 'anthropic', modelId: 'claude-opus-5-5', thinkingLevel: 'high' },
          executor: { provider: 'anthropic', modelId: 'claude-fable-5', thinkingLevel: 'low' },
        })
      } finally {
        await initial.close()
      }
    } finally {
      u1.close()
    }

    // Leave conversation idle with phase='plan' and execute-shaped modelTools (simulating an
    // abort between enter_plan_mode's commit with deferModelTools:true and OrchestratorSyncToolsTask)
    const u2 = await openUnifiedDatabase(dbPath)
    try {
      const { models } = makeModels()
      const raw = await Harness.open(
        u2.storage,
        { models, registry: createRegistry() },
        BACKGROUND_CONTEXT
      )
      try {
        const convId = conversationIdOf(id)
        await raw.commit(async (tx) => {
          const orch = await tx.doc(OrchestratorDoc, convId)
          await applyOrchestratorPhaseInTx(tx, convId, orch, 'execute')
          await applyOrchestratorPhaseInTx(tx, convId, orch, 'plan', { deferModelTools: true })
        }, BACKGROUND_CONTEXT)
      } finally {
        await raw.close(BACKGROUND_CONTEXT)
      }
    } finally {
      u2.close()
    }

    // Reopen MultiDurableHarness and submit next prompt: resetOrchestratorIfIdleBeforeSubmit must
    // reconcile modelTools to plan-phase BEFORE admitting so Planner sees exit_plan_mode, not edit.
    const seenTools: string[][] = []
    const u3 = await openUnifiedDatabase(dbPath)
    try {
      const { models, faux } = makeModels()
      const reopened = await openMultiDurableHarness({
        storage: u3.storage,
        models,
        useLocalDaemon: false,
        sandbox: 'off',
        codemode: false,
        subagents: false,
        policy: false,
      })
      try {
        await reopened.openConversation({ conversationId: id, cwd })
        faux.setResponses([
          (transcript: TranscriptContext) => {
            const active = new Set<string>()
            for (const msg of transcript.messages) {
              if (msg.role !== 'system') continue
              for (const r of msg.toolsRemoved ?? []) active.delete(r.name)
              for (const a of msg.toolsAdded ?? []) active.add(a.name)
            }
            seenTools.push([...active])
            return fauxAssistantMessage([fauxText('Ready to plan again.')])
          },
        ])
        const res = await reopened.prompt(id, 'Continue planning')
        expect(res.status).toBe('done')
        expect(seenTools[0]).toContain('exit_plan_mode')
        expect(seenTools[0]).not.toContain('enter_plan_mode')
        expect(seenTools[0]).not.toContain('edit')
        expect(seenTools[0]).not.toContain('write')
      } finally {
        await reopened.close()
      }
    } finally {
      u3.close()
    }
  })
})
