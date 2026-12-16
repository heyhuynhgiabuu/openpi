import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { evaluateHardPolicy, planUnifiedPolicy } from '../electron/pi/durable/policyEvaluation'
import { buildSubagentPolicyBounds } from '../electron/pi/durable/subagentPolicy'
import { openPermissionStore } from '../electron/services/permissionStore'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { SessionIndexStore } from '../electron/session/sessionIndex'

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

describe('subagent compartmentalization — out-of-band policy bounds & scoped prompt sections', () => {
  it('enforces readonly, allowedTools, denyMcp, and denyBrowser out-of-band in evaluateHardPolicy', () => {
    const readonlyBounds = buildSubagentPolicyBounds({
      name: 'reviewer',
      description: 'Read-only auditor',
      instructions: 'Audit diff.',
      scope: 'global',
      readonly: true,
      tools: ['read', 'grep', 'find', 'bash'],
    })
    expect(readonlyBounds).toMatchObject({
      presetName: 'reviewer',
      readonly: true,
      allowedTools: ['read'],
      denyMcp: true,
      denyBrowser: true,
    })

    const ws = '/tmp/ws'
    const ctx = { workspacePath: ws, policyDoc: { presetBounds: readonlyBounds } }
    expect(
      evaluateHardPolicy(
        { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'src/a.ts' } },
        ctx
      )
    ).toBeUndefined()
    expect(
      evaluateHardPolicy(
        {
          type: 'toolCall',
          id: 'c2',
          name: 'write',
          arguments: { path: 'src/a.ts', content: 'x' },
        },
        ctx
      )?.block
    ).toContain('read-only preset "reviewer"')
    expect(
      evaluateHardPolicy(
        { type: 'toolCall', id: 'c3', name: 'bash', arguments: { command: 'ls' } },
        ctx
      )?.block
    ).toContain('read-only preset "reviewer"')
    expect(
      evaluateHardPolicy(
        { type: 'toolCall', id: 'c4', name: 'codemode', arguments: { code: '1' } },
        ctx
      )?.block
    ).toContain('read-only preset "reviewer"')

    const scopedBounds = buildSubagentPolicyBounds({
      name: 'builder',
      description: 'Code worker',
      instructions: 'Build',
      scope: 'global',
      readonly: false,
      tools: ['read', 'bash'],
    })
    expect(scopedBounds).toMatchObject({
      presetName: 'builder',
      allowedTools: ['read', 'bash'],
      denyMcp: true,
      denyBrowser: true,
    })
    const scopedCtx = { workspacePath: ws, policyDoc: { presetBounds: scopedBounds } }
    expect(
      evaluateHardPolicy(
        { type: 'toolCall', id: 's1', name: 'bash', arguments: { command: 'echo ok' } },
        scopedCtx
      )
    ).toBeUndefined()
    expect(
      evaluateHardPolicy(
        {
          type: 'toolCall',
          id: 's2',
          name: 'write',
          arguments: { path: 'src/a.ts', content: 'x' },
        },
        scopedCtx
      )?.block
    ).toContain('not permitted for preset "builder"')
    expect(
      evaluateHardPolicy(
        { type: 'toolCall', id: 's3', name: 'mcp__slack__post', arguments: {} },
        scopedCtx
      )?.block
    ).toContain('external MCP tools are disabled')
    expect(
      evaluateHardPolicy(
        { type: 'toolCall', id: 's4', name: 'browser_navigate_page', arguments: {} },
        scopedCtx
      )?.block
    ).toContain('browser tools are disabled')

    // Explicit `tools` list containing ONLY `subagent_*` must fail CLOSED (`allowedTools: []`).
    const emptyAfterStrip = buildSubagentPolicyBounds({
      name: 'spawner-only',
      description: 'Misconfigured preset',
      instructions: 'Try tools',
      scope: 'global',
      readonly: false,
      tools: ['subagent', 'subagent_run'],
    })
    expect(emptyAfterStrip).toMatchObject({
      allowedTools: [],
      denyMcp: true,
      denyBrowser: true,
    })
    const emptyCtx = { workspacePath: ws, policyDoc: { presetBounds: emptyAfterStrip } }
    expect(
      evaluateHardPolicy(
        { type: 'toolCall', id: 'e1', name: 'read', arguments: { path: 'src/a.ts' } },
        emptyCtx
      )?.block
    ).toContain('not permitted for preset "spawner-only"')
  })

  it('preserves global strict default and blocks inherited allowedReadPaths for readonly subagents', async () => {
    const dir = makeTempDir('openpi-subagent-strict-read-')
    const ws = path.join(dir, 'ws')
    const agentDir = path.join(dir, 'agent')
    const outsideFile = path.join(dir, 'parent-granted.txt')
    fs.mkdirSync(ws, { recursive: true })
    fs.mkdirSync(path.join(agentDir, 'agents'), { recursive: true })
    fs.writeFileSync(outsideFile, 'PARENT_ONLY_SECRET')
    fs.writeFileSync(
      path.join(agentDir, 'agents', 'reviewer.md'),
      '---\nname: reviewer\nreadonly: true\n---\nAudit only.\n'
    )

    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)
      // Set global default to `strict` (parent has no modeOverride).
      await store.setDefaultMode('local', 'strict')

      // Verify planUnifiedPolicy keeps global 'strict' when readonly preset has no modeOverride,
      // and caps global 'yolo' to 'scoped'.
      const readonlyBounds = buildSubagentPolicyBounds({
        name: 'reviewer',
        description: '',
        instructions: '',
        scope: 'global',
        readonly: true,
      })
      const strictPlan = await planUnifiedPolicy(
        { type: 'toolCall', id: 'r-strict', name: 'read', arguments: { path: outsideFile } },
        { workspacePath: ws, permissionStore: store, policyDoc: { presetBounds: readonlyBounds } }
      )
      expect(strictPlan.kind).toBe('gate')

      let parentTurn = 0
      const faux = fauxProvider()
      faux.setResponses(
        Array.from({ length: 6 }, () => (context) => {
          const msgs = JSON.stringify(context.messages)
          if (msgs.includes('grant then delegate')) {
            parentTurn += 1
            if (parentTurn === 1) {
              return fauxAssistantMessage(
                [fauxToolCall('read', { path: outsideFile }, { id: 'p-read' })],
                { stopReason: 'toolUse' }
              )
            }
            if (parentTurn === 2) {
              return fauxAssistantMessage(
                [
                  fauxToolCall(
                    'subagent',
                    { task: 'read parent file', preset: 'reviewer' },
                    { id: 'p-sub' }
                  ),
                ],
                { stopReason: 'toolUse' }
              )
            }
            return fauxAssistantMessage([fauxText('parent done')])
          }
          if (!msgs.includes('Blocked by desktop policy')) {
            return fauxAssistantMessage(
              [fauxToolCall('read', { path: outsideFile }, { id: 'c-read' })],
              { stopReason: 'toolUse' }
            )
          }
          return fauxAssistantMessage([fauxText('child done')])
        })
      )
      const models = createModels()
      models.setProvider(faux.provider)
      const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

      const harness = await openMultiDurableHarness({
        storage: new MemoryStorage(),
        models,
        userAgentDir: agentDir,
        permissionStore: store,
        useLocalDaemon: false,
        codemode: false,
        subagents: true,
      })
      try {
        const root = await harness.createConversation({ cwd: ws, model: modelRef })
        const run = harness.prompt(root.conversationId, 'grant then delegate', 'req-grant-iso')

        // 1) Parent reads outsideFile -> user grants for conversation.
        await vi.waitFor(async () => {
          const gates = await harness.listPendingUiGates()
          expect(gates).toHaveLength(1)
          expect(gates[0]?.conversationId).toBe(root.conversationId)
        })
        const [parentGate] = await harness.listPendingUiGates()
        if (!parentGate) throw new Error('Expected parent read gate')
        await harness.resolveUiGate({
          id: parentGate.gateId,
          confirmed: true,
          rememberScope: 'conversation',
        })

        // 2) Readonly subagent tries to read the SAME outsideFile -> MUST still park at a gate
        //    (must NOT inherit parent's allowedReadPaths!) AND retain global 'strict' mode!
        await vi.waitFor(async () => {
          const gates = await harness.listPendingUiGates()
          expect(gates).toHaveLength(1)
          expect(gates[0]?.conversationId).not.toBe(root.conversationId)
        })
        const [childGate] = await harness.listPendingUiGates()
        if (!childGate) throw new Error('Expected readonly subagent gate')
        const childPerm = await harness.getConversationPermission(childGate.conversationId)
        expect(childPerm.effectiveMode).toBe('strict')
        await harness.resolveUiGate({ id: childGate.gateId, confirmed: false })
        await run
      } finally {
        await harness.close()
      }
    } finally {
      await unified.close()
    }
  })

  it('appends stripped-tool note, blocks YOLO outside-workspace read without gate, omits prompts, and filters skills for subagents', async () => {
    const dir = makeTempDir('openpi-subagent-compart-')
    const ws = path.join(dir, 'ws')
    const agentDir = path.join(dir, 'agent')
    const outsideFile = path.join(dir, 'outside.txt')
    fs.mkdirSync(ws, { recursive: true })
    fs.mkdirSync(path.join(agentDir, 'agents'), { recursive: true })
    fs.mkdirSync(path.join(agentDir, 'prompts'), { recursive: true })
    fs.mkdirSync(path.join(agentDir, 'skills', 'pi-laws'), { recursive: true })
    fs.mkdirSync(path.join(agentDir, 'skills', 'other-skill'), { recursive: true })
    fs.writeFileSync(outsideFile, 'OUTSIDE_DATA')
    fs.writeFileSync(
      path.join(agentDir, 'prompts', 'release.md'),
      '---\ndescription: Release checklist\n---\nRun release.'
    )
    fs.writeFileSync(
      path.join(agentDir, 'skills', 'pi-laws', 'SKILL.md'),
      '---\nname: pi-laws\ndescription: Core engineering laws\n---\nLaws body.'
    )
    fs.writeFileSync(
      path.join(agentDir, 'skills', 'other-skill', 'SKILL.md'),
      '---\nname: other-skill\ndescription: Unrelated skill\n---\nOther body.'
    )
    fs.writeFileSync(
      path.join(agentDir, 'agents', 'reviewer.md'),
      [
        '---',
        'name: reviewer',
        'description: Independent reviewer',
        'readonly: true',
        'tools: read, grep, find, bash',
        'skills: pi-laws',
        '---',
        'Audit changes carefully.',
      ].join('\n')
    )

    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)

      let childSystemText = ''
      let parentSystemText = ''
      let parentTurn = 0
      const faux = fauxProvider()
      faux.setResponses(
        Array.from({ length: 6 }, () => (context) => {
          const msgs = JSON.stringify(context.messages)
          const sys = JSON.stringify(context.messages.filter((m) => m.role === 'system'))
          if (msgs.includes('audit this repo')) {
            parentTurn += 1
            if (parentTurn === 1) {
              parentSystemText = sys
              return fauxAssistantMessage(
                [
                  fauxToolCall(
                    'subagent',
                    { task: 'inspect outside file', preset: 'reviewer' },
                    { id: 'r1' }
                  ),
                ],
                { stopReason: 'toolUse' }
              )
            }
            return fauxAssistantMessage([fauxText('parent done')])
          }
          if (!childSystemText) {
            childSystemText = sys
            // Even though parent is in YOLO mode, readonly subagent reading outside workspace MUST park at a gate!
            return fauxAssistantMessage(
              [fauxToolCall('read', { path: outsideFile }, { id: 'cr1' })],
              { stopReason: 'toolUse' }
            )
          }
          return fauxAssistantMessage([fauxText('reviewer done')])
        })
      )

      const models = createModels()
      models.setProvider(faux.provider)
      const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

      const harness = await openMultiDurableHarness({
        storage: new MemoryStorage(),
        models,
        userAgentDir: agentDir,
        permissionStore: store,
        useLocalDaemon: false,
        codemode: false,
        subagents: true,
      })
      try {
        const root = await harness.createConversation({ cwd: ws, model: modelRef })
        // Put parent into YOLO mode!
        await harness.setConversationPermissionMode(root.conversationId, 'yolo')

        const promptPromise = harness.prompt(root.conversationId, 'audit this repo', 'req-compart')
        // Readonly subagent MUST NOT inherit YOLO bypass on outside-workspace read — must park at gate!
        await vi.waitFor(
          async () => {
            const pending = await harness.listPendingUiGates()
            expect(pending.length).toBeGreaterThanOrEqual(1)
          },
          { timeout: 4_000 }
        )
        const [gate] = await harness.listPendingUiGates()
        if (!gate) throw new Error('Expected readonly subagent scope gate')
        expect(gate.conversationId).not.toBe(root.conversationId)
        // Deny the outside-workspace read
        await harness.resolveUiGate({ id: gate.gateId, confirmed: false })
        await promptPromise

        // Parent saw /release prompt template & both skills; child omitted /release and filtered to pi-laws only.
        expect(parentSystemText).toContain('/release')
        expect(parentSystemText).toContain('other-skill')
        expect(childSystemText).not.toContain('/release')
        expect(childSystemText).toContain('pi-laws')
        expect(childSystemText).not.toContain('other-skill')
        expect(childSystemText).toContain('restricted to `read`')
        expect(childSystemText).toContain('grep, find, bash')
      } finally {
        await harness.close()
      }
    } finally {
      await unified.close()
    }
  })
})
