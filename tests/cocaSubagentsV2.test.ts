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
import { afterEach, describe, expect, it } from 'vitest'
import { openMultiDurableHarness } from '../server/pi/durable/multiHarness'
import {
  compileSubagentOutputSchema,
  parseSubagentJsonText,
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

const FORKER_MD = `---
name: forker
description: Forked analyzer
models: broken/primary, backup/secondary
---
Return concise JSON only.
`

function makeWorkerProvider(
  provider: string,
  modelId: string,
  texts: Array<{ text?: string; error?: string }>
) {
  const p = fauxProvider({ provider, models: [{ id: modelId, name: modelId, reasoning: false }] })
  p.setResponses(
    texts.map(
      (item) => () =>
        item.error
          ? fauxAssistantMessage([], { stopReason: 'error' as const, errorMessage: item.error })
          : fauxAssistantMessage([fauxText(item.text ?? '')], { stopReason: 'stop' as const })
    )
  )
  return p
}

describe('Subagents v2 (context: fork + structured schema)', () => {
  it('validates schema guardrails (rejects $ref, oversized, deep, long pattern) and parses JSON blocks', () => {
    expect(
      compileSubagentOutputSchema({ type: 'object', properties: { $ref: { type: 'string' } } }).ok
    ).toBe(false)
    expect(compileSubagentOutputSchema({ $ref: '#/defs/x' }).ok).toBe(false)
    expect(compileSubagentOutputSchema({ $dynamicRef: '#x' }).ok).toBe(false)
    expect(compileSubagentOutputSchema({ type: 'string', pattern: 'a'.repeat(300) }).ok).toBe(false)
    expect(
      compileSubagentOutputSchema({ type: 'object', description: 'x'.repeat(17 * 1024) }).ok
    ).toBe(false)

    let deep: Record<string, unknown> = { type: 'string' }
    for (let i = 0; i < 10; i += 1) deep = { type: 'object', properties: { a: deep } }
    expect(compileSubagentOutputSchema(deep).ok).toBe(false)

    const valid = compileSubagentOutputSchema({
      type: 'object',
      properties: { count: { type: 'number' }, ok: { type: 'boolean' } },
      required: ['count', 'ok'],
      additionalProperties: false,
    })
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.validate({ count: 3, ok: true }).ok).toBe(true)
      expect(valid.validate({ count: '3', ok: true }).ok).toBe(false)
    }
    expect(parseSubagentJsonText('```json\n{"a":1}\n```')).toEqual({ ok: true, value: { a: 1 } })
    expect(parseSubagentJsonText('plain prose')).toMatchObject({ ok: false })
  })

  it('forks parent history before invoking toolCall, keeps owner_task_id, triggers failover on child, and retries schema once', async () => {
    const dir = makeTempDir('coca-subv2-')
    const db = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    const seenChildContexts: string[] = []
    let parentToolResult = ''
    let brokenCalls = 0
    let backupCalls = 0
    try {
      const parent = fauxProvider({
        provider: 'parent',
        models: [{ id: 'main', name: 'Main', reasoning: false }],
      })
      const broken = fauxProvider({
        provider: 'broken',
        models: [{ id: 'primary', name: 'Primary', reasoning: false }],
      })
      const backup = fauxProvider({
        provider: 'backup',
        models: [{ id: 'secondary', name: 'Secondary', reasoning: false }],
      })
      parent.setResponses([
        () =>
          fauxAssistantMessage([fauxText('PARENT_CONTEXT_SECRET_TOKEN')], {
            stopReason: 'stop' as const,
          }),
        () =>
          fauxAssistantMessage(
            [
              fauxToolCall(
                'subagent',
                {
                  title: 'Forked Analyzer',
                  preset: 'forker',
                  task: 'Summarize token and return JSON.',
                  context: 'fork',
                  schema: {
                    type: 'object',
                    properties: { found: { type: 'string' } },
                    required: ['found'],
                  },
                },
                { id: 'fork-call-1' }
              ),
            ],
            { stopReason: 'toolUse' as const }
          ),
        (ctx) => {
          parentToolResult = JSON.stringify(ctx)
          return fauxAssistantMessage([fauxText('All done.')], { stopReason: 'stop' as const })
        },
      ])
      broken.setResponses([
        (ctx) => {
          brokenCalls += 1
          seenChildContexts.push(JSON.stringify(ctx.messages))
          return fauxAssistantMessage([], {
            stopReason: 'error' as const,
            errorMessage: 'HTTP 429 quota exceeded',
          })
        },
      ])
      backup.setResponses([
        (ctx) => {
          backupCalls += 1
          seenChildContexts.push(JSON.stringify(ctx.messages))
          return fauxAssistantMessage([fauxText('not valid json yet')], {
            stopReason: 'stop' as const,
          })
        },
        (ctx) => {
          backupCalls += 1
          seenChildContexts.push(JSON.stringify(ctx.messages))
          return fauxAssistantMessage([fauxText('{"found":"PARENT_CONTEXT_SECRET_TOKEN"}')], {
            stopReason: 'stop' as const,
          })
        },
      ])
      const models = createModels()
      models.setProvider(parent.provider)
      models.setProvider(broken.provider)
      models.setProvider(backup.provider)
      const userDir = path.join(dir, 'agent')
      fs.mkdirSync(path.join(userDir, 'agents'), { recursive: true })
      fs.writeFileSync(path.join(userDir, 'agents', 'forker.md'), FORKER_MD)
      const harness = await openMultiDurableHarness({
        storage: db.storage,
        models,
        userAgentDir: userDir,
        sandbox: 'off',
        policy: false,
        codemode: false,
        subagents: true,
      })
      try {
        const created = await harness.createConversation({
          cwd: dir,
          model: { provider: 'parent', modelId: 'main' },
        })
        await harness.prompt(created.conversationId, 'remember PARENT_CONTEXT_SECRET_TOKEN')
        const res = await harness.prompt(created.conversationId, 'run forked subagent')
        expect(res.status).toBe('done')
        expect(seenChildContexts.length, `parentToolResult=${parentToolResult}`).toBeGreaterThan(0)
        expect(seenChildContexts[0]).toContain('PARENT_CONTEXT_SECRET_TOKEN')
        expect(seenChildContexts[0]).not.toContain('fork-call-1')
        expect(brokenCalls).toBe(1)
        expect(backupCalls).toBe(2)
        const owned = await db.db.all<{ id: number; owner_task_id: number | null }>(
          'select id, owner_task_id from pi_conversations where id != ?',
          created.conversationId
        )
        expect(owned).toHaveLength(1)
        expect(owned[0].owner_task_id).not.toBeNull()
        const policyRow = await db.db.get<{ content: string }>(
          `select r.content from pi_documents d join pi_document_revisions r on r.document_id = d.id
           where d.kind = 'openpi.policy.conversation' and d.scope_kind = 'conversation' and d.owner_id = ?
           order by r.seq desc limit 1`,
          owned[0].id
        )
        const childPolicy = JSON.parse(policyRow?.content ?? '{}') as {
          rootConversationId?: number
        }
        expect(childPolicy.rootConversationId).toBe(created.conversationId)
        expect(parentToolResult).toContain('PARENT_CONTEXT_SECRET_TOKEN')
        expect(parentToolResult).toContain('backup/secondary')
      } finally {
        await harness.close()
      }
      await db.storage.close(BACKGROUND_CONTEXT).catch(() => undefined)
    } finally {
      await db.close()
    }
  })

  it('returns isError=true cleanly when structured schema validation still fails after 1 repair retry', async () => {
    const dir = makeTempDir('coca-subv2-fail-')
    const db = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    let capturedToolMessage = ''
    try {
      const parent = fauxProvider({
        provider: 'parent',
        models: [{ id: 'main', name: 'Main', reasoning: false }],
      })
      const worker = makeWorkerProvider('worker', 'strict', [
        { text: 'still not json 1' },
        { text: '{"count":"wrong-type"}' },
      ])
      parent.setResponses([
        () =>
          fauxAssistantMessage(
            [
              fauxToolCall(
                'subagent',
                {
                  title: 'Invalid JSON Worker',
                  preset: 'strict',
                  task: 'Return JSON object with numeric count.',
                  schema: {
                    type: 'object',
                    properties: { count: { type: 'number' } },
                    required: ['count'],
                  },
                },
                { id: 'strict-call-1' }
              ),
            ],
            { stopReason: 'toolUse' as const }
          ),
        (ctx) => {
          capturedToolMessage = JSON.stringify(ctx.messages)
          return fauxAssistantMessage([fauxText('Handled schema error.')], {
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
        path.join(userDir, 'agents', 'strict.md'),
        '---\nname: strict\ndescription: Strict worker\nmodels: worker/strict\n---\nReturn JSON.\n'
      )
      const harness = await openMultiDurableHarness({
        storage: db.storage,
        models,
        userAgentDir: userDir,
        sandbox: 'off',
        policy: false,
        codemode: false,
        subagents: true,
      })
      try {
        const created = await harness.createConversation({
          cwd: dir,
          model: { provider: 'parent', modelId: 'main' },
        })
        const res = await harness.prompt(created.conversationId, 'run strict schema worker')
        expect(res.status).toBe('done')
        expect(capturedToolMessage).toContain('"isError":true')
        expect(capturedToolMessage).toMatch(/schema/i)
      } finally {
        await harness.close()
      }
      await db.storage.close(BACKGROUND_CONTEXT).catch(() => undefined)
    } finally {
      await db.close()
    }
  })
})
