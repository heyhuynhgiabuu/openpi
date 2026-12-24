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
import type { ConversationId, EntryId, EntryRecord, Tx } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { openMultiDurableHarness } from '../server/pi/durable/multiHarness'
import { findSafeSubagentForkEntry } from '../server/pi/durable/subagentFork'
import {
  compileSubagentOutputSchema,
  parseSubagentJsonText,
  SUBAGENT_SCHEMA_MAX_OUTPUT_BYTES,
} from '../server/pi/durable/subagentSchema'
import { openUnifiedDatabase } from '../server/services/unifiedDb'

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

describe('Subagents v2 edge regressions', () => {
  it('rejects $recursiveRef, prototype keys, pattern, and patternProperties (ReDoS prevention)', () => {
    expect(compileSubagentOutputSchema({ $recursiveRef: '#' }).ok).toBe(false)
    expect(compileSubagentOutputSchema(JSON.parse('{"__proto__":{"a":1}}')).ok).toBe(false)
    expect(
      compileSubagentOutputSchema({ type: 'object', properties: { constructor: {} } }).ok
    ).toBe(false)
    expect(compileSubagentOutputSchema({ type: 'string', pattern: '^(a+)+$' }).ok).toBe(false)
    expect(
      compileSubagentOutputSchema({
        type: 'object',
        patternProperties: { '^(a+)+$': { type: 'string' } },
      }).ok
    ).toBe(false)
    const shared = { type: 'string' }
    expect(
      compileSubagentOutputSchema({ type: 'object', properties: { a: shared, b: shared } }).ok
    ).toBe(true)
    expect(
      compileSubagentOutputSchema({
        type: 'object',
        properties: { pattern: { type: 'string' } },
        required: ['pattern'],
      }).ok
    ).toBe(true)
    expect(
      compileSubagentOutputSchema({ type: 'array', items: { type: 'integer' }, uniqueItems: true })
        .ok
    ).toBe(false)
    expect(
      compileSubagentOutputSchema({ enum: [{ pattern: 'plain', uniqueItems: true }] }).ok
    ).toBe(true)
    expect(compileSubagentOutputSchema({ const: { patternProperties: { a: 1 } } }).ok).toBe(true)
    expect(
      compileSubagentOutputSchema({
        type: 'object',
        properties: { enum: { type: 'string', pattern: '^(a+)+$' } },
      }).ok
    ).toBe(false)
    expect(
      compileSubagentOutputSchema(JSON.parse('{"const":{"__proto__":{"polluted":true}}}')).ok
    ).toBe(false)
    const bigJson = JSON.stringify({ data: 'x'.repeat(SUBAGENT_SCHEMA_MAX_OUTPUT_BYTES + 1) })
    expect(parseSubagentJsonText(bigJson).ok).toBe(false)
  })

  it('returns undefined from findSafeSubagentForkEntry when only unresolved toolCall entries precede callId', async () => {
    const items = [
      {
        id: 3 as EntryId,
        model: [
          {
            role: 'assistant',
            content: [{ type: 'toolCall', id: 'call-sub', name: 'subagent', arguments: {} }],
          },
        ],
      },
      {
        id: 2 as EntryId,
        head: 2 as EntryId,
        model: [
          {
            role: 'assistant',
            content: [{ type: 'toolCall', id: 'unresolved-call', name: 'read', arguments: {} }],
          },
        ],
      },
    ] as unknown as EntryRecord[]
    const tx = {
      scanEntries: async () => ({ items, next: undefined }),
    } as unknown as Tx
    expect(await findSafeSubagentForkEntry(tx, 1 as ConversationId, 'call-sub')).toBeUndefined()
  })

  it('keeps write/edit tools on forked task-owned subagents when split-orchestrator parent is in execute phase and supports sibling forks', async () => {
    const dir = makeTempDir('coca-subv2-orch-')
    const db = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    const workerCalls: string[][] = []
    let parentResults = ''
    try {
      const parent = fauxProvider({
        provider: 'parent',
        models: [
          { id: 'plan', name: 'Plan', reasoning: false },
          { id: 'exec', name: 'Exec', reasoning: false },
        ],
      })
      const worker = fauxProvider({
        provider: 'worker',
        models: [{ id: 'w1', name: 'W1', reasoning: false }],
      })
      parent.setResponses([
        () => fauxAssistantMessage([fauxText('SEED_FACT_42')], { stopReason: 'stop' as const }),
        () =>
          fauxAssistantMessage(
            [fauxToolCall('exit_plan_mode', { plan: 'Run sibling forks.' }, { id: 'exit-plan-1' })],
            { stopReason: 'toolUse' as const }
          ),
        () =>
          fauxAssistantMessage(
            [
              fauxToolCall(
                'subagent',
                {
                  title: 'Sibling A',
                  preset: 'writer',
                  task: 'Return JSON.',
                  context: 'fork',
                  schema: {
                    type: 'object',
                    properties: { tag: { type: 'string' } },
                    required: ['tag'],
                  },
                },
                { id: 'sib-a' }
              ),
              fauxToolCall(
                'subagent',
                {
                  title: 'Sibling B',
                  preset: 'writer',
                  task: 'Return JSON.',
                  context: 'fork',
                  schema: {
                    type: 'object',
                    properties: { tag: { type: 'string' } },
                    required: ['tag'],
                  },
                },
                { id: 'sib-b' }
              ),
            ],
            { stopReason: 'toolUse' as const }
          ),
        (ctx) => {
          parentResults = JSON.stringify(ctx.messages)
          return fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' as const })
        },
      ])
      worker.setResponses([
        () => {
          workerCalls.push(['called'])
          return fauxAssistantMessage([fauxText('{"tag":"A_OK"}')], {
            stopReason: 'stop' as const,
          })
        },
        () => {
          workerCalls.push(['called'])
          return fauxAssistantMessage([fauxText('{"tag":"B_OK"}')], {
            stopReason: 'stop' as const,
          })
        },
      ])
      const models = createModels()
      models.setProvider(parent.provider)
      models.setProvider(worker.provider)
      const userDir = path.join(dir, 'agent')
      fs.mkdirSync(path.join(userDir, 'agents'), { recursive: true })
      fs.writeFileSync(
        path.join(userDir, 'agents', 'writer.md'),
        '---\nname: writer\ndescription: Writer\ntools: read, write, edit\nmodels: worker/w1\n---\nReturn JSON.\n'
      )
      const harness = await openMultiDurableHarness({
        storage: db.storage,
        models,
        userAgentDir: userDir,
        sandbox: 'off',
        policy: true,
        codemode: false,
        subagents: true,
      })
      try {
        const created = await harness.createConversation({
          cwd: dir,
          model: { provider: 'parent', modelId: 'plan' },
        })
        await harness.setOrchestrator(created.conversationId, {
          enabled: true,
          planner: { provider: 'parent', modelId: 'plan', thinkingLevel: 'off' },
          executor: { provider: 'parent', modelId: 'exec', thinkingLevel: 'off' },
          reviewCadence: 0,
        })
        await harness.prompt(created.conversationId, 'remember SEED_FACT_42')
        const res = await harness.prompt(created.conversationId, 'exit plan and spawn siblings')
        expect(res.status).toBe('done')
        expect(workerCalls, `parentResults=${parentResults}`).toHaveLength(2)
        expect(parentResults).toContain('A_OK')
        expect(parentResults).toContain('B_OK')
        const childAgentDocs = await db.db.all<{ content: string }>(
          `select r.content from pi_documents d join pi_document_revisions r on r.document_id = d.id
           where d.kind = 'pi.agent' and d.owner_id != ?`,
          created.conversationId
        )
        for (const row of childAgentDocs) {
          const doc = JSON.parse(row.content) as { modelTools?: { remove?: string[] } }
          expect(doc.modelTools?.remove ?? []).not.toContain('write')
          expect(doc.modelTools?.remove ?? []).not.toContain('edit')
        }
        const childOrchRows = await db.db.all<{ content: string }>(
          `select r.content from pi_documents d join pi_document_revisions r on r.document_id = d.id
           where d.kind = 'openpi.orchestrator.state' and d.owner_id != ?`,
          created.conversationId
        )
        expect(childOrchRows.length).toBeGreaterThanOrEqual(2)
        expect(
          childOrchRows.every(
            (r) => (JSON.parse(r.content) as { phase?: string }).phase === 'execute'
          )
        ).toBe(true)
      } finally {
        await harness.close()
      }
      await db.storage.close(BACKGROUND_CONTEXT).catch(() => undefined)
    } finally {
      await db.close()
    }
  })
})
