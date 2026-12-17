import { describe, expect, it } from 'vitest'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai'
import {
  AgentDoc,
  createRegistry,
  Harness,
  MemoryStorage,
  type JsonObject,
  type ToolHookCall,
} from '@earendil-works/pi-durable'
import { conversationIdOf } from '../electron/pi/durable/ids'
import { isStrictlyReadOnlyBash } from '../electron/pi/durable/orchestratorBashGuard'
import { OrchestratorDoc, updatePhaseModelTools } from '../electron/pi/durable/orchestratorDoc'
import { evaluateHardPolicy, planUnifiedPolicy } from '../electron/pi/durable/policyEvaluation'
import { buildMacosSeatbeltProfile } from '../electron/services/macosSandbox'
import { canonicalizeLocalPath } from '../electron/services/protectedPathsNorm'

function call(name: string, args: JsonObject = {}): ToolHookCall {
  return { type: 'toolCall', id: `call-${name}`, name, arguments: args }
}

describe('Orchestrator plan-mode policy enforcement', () => {
  it('hard-blocks mutating tools and non-readonly subagents BEFORE YOLO mode', async () => {
    const blockedTools = [
      call('write', { path: 'a.ts', content: 'x' }),
      call('edit', { path: 'a.ts', oldText: 'a', newText: 'b' }),
      call('subagent_spawn', { name: 'worker', task: 'edit' }),
      call('subagent_message', { name: 'worker', message: 'go' }),
      call('browser_click', { uid: 'btn-1' }),
      call('browser_fill', { uid: 'in-1', value: 'hi' }),
      call('browser_press_key', { key: 'Enter' }),
      call('mcp__chrome__evaluate_script', { function: '() => 1' }),
    ]

    for (const toolCall of blockedTools) {
      const hard = evaluateHardPolicy(toolCall, {
        workspacePath: '/tmp/ws',
        mode: 'yolo',
        orchestratorPlanMode: true,
      })
      expect(hard, `expected hard block for ${toolCall.name}`).toBeDefined()
      expect(hard?.block).toContain('Orchestrator plan mode')

      const plan = await planUnifiedPolicy(toolCall, {
        workspacePath: '/tmp/ws',
        mode: 'yolo',
        orchestratorPlanMode: true,
      })
      expect(plan.kind).toBe('block')
    }

    // Presetless or non-readonly subagent is blocked even in YOLO
    const presetless = evaluateHardPolicy(call('subagent', { task: 'do stuff' }), {
      workspacePath: '/tmp/ws',
      mode: 'yolo',
      orchestratorPlanMode: true,
      orchestratorSubagentReadonly: false,
    })
    expect(presetless?.block).toContain('readonly: true')

    // Read-only subagent preset and `read` are allowed
    const readonlySub = await planUnifiedPolicy(
      call('subagent', { preset: 'explore', task: 'inspect' }),
      {
        workspacePath: '/tmp/ws',
        mode: 'yolo',
        orchestratorPlanMode: true,
        orchestratorSubagentReadonly: true,
      }
    )
    expect(readonlySub.kind).toBe('allow')

    const readTool = await planUnifiedPolicy(call('read', { path: '/tmp/ws/README.md' }), {
      workspacePath: '/tmp/ws',
      mode: 'scoped',
      orchestratorPlanMode: true,
    })
    expect(readTool.kind).toBe('allow')
  })

  it('classifies strictly read-only bash commands and rejects mutations/substitutions', () => {
    const allowed = [
      'rg -n "OrchestratorDoc" electron/',
      'git status --short',
      'git --no-pager diff HEAD~1',
      'git log -n 10 --oneline',
      'git show HEAD:package.json',
      'git branch --list "feat/*"',
      'git branch --show-current',
      'git tag --list',
      'find src -name "*.ts" | sort | head -n 20',
      'ls -la && wc -l package.json',
      'cat README.md | grep -i "openpi"',
      'tail -n 50 app.log',
      'echo "a > b" | wc -c',
    ]
    for (const cmd of allowed) {
      expect(isStrictlyReadOnlyBash(cmd), `expected read-only: ${cmd}`).toBe(true)
    }

    const rejected = [
      '',
      '   ',
      'echo hi > out.txt',
      'cat a.txt >> b.txt',
      'rg foo 2>/dev/null',
      'echo $(rm -rf /tmp/x)',
      'echo "$(whoami)"',
      'echo `id`',
      'cat <(ls)',
      'ls | tee out.txt',
      'find . -name "*.tmp" | xargs rm',
      'find . -delete',
      'find . -exec rm {} +',
      'tail -f app.log',
      'tail -n 10 -F app.log',
      'git checkout main',
      'git commit -m "x"',
      'git -c core.fsmonitor=evil status',
      'git diff --output=patch.diff',
      'git branch new-branch',
      'git branch -D old',
      'git tag v1.0.0',
      'sort -o file.txt file.txt',
      'rm -f foo.ts',
      'sed -i "" "s/a/b/" foo.ts',
      'node -e "console.log(1)"',
      'npm test',
      'ls &',
    ]
    for (const cmd of rejected) {
      expect(isStrictlyReadOnlyBash(cmd), `expected NOT read-only: ${cmd}`).toBe(false)
    }
  })

  it('gates non-read-only bash behind confirm even in YOLO mode, while auto-allowing read-only bash', async () => {
    const readOnlyPlan = await planUnifiedPolicy(
      call('bash', { command: 'git status && rg foo src' }),
      {
        workspacePath: '/tmp/ws',
        mode: 'yolo',
        orchestratorPlanMode: true,
      }
    )
    expect(readOnlyPlan.kind).toBe('allow')

    const mutatingPlan = await planUnifiedPolicy(call('bash', { command: 'npm run build' }), {
      workspacePath: '/tmp/ws',
      mode: 'yolo',
      orchestratorPlanMode: true,
    })
    expect(mutatingPlan.kind).toBe('gate')
    if (mutatingPlan.kind === 'gate') {
      expect(mutatingPlan.request.title).toContain('Plan mode')
    }

    // Outside plan mode, YOLO still auto-allows bash
    const executePlan = await planUnifiedPolicy(call('bash', { command: 'npm run build' }), {
      workspacePath: '/tmp/ws',
      mode: 'yolo',
      orchestratorPlanMode: false,
    })
    expect(executePlan.kind).toBe('allow')
  })

  it('omits canonicalWs from writable subpaths and .env.example allow rule in Seatbelt readOnlyWorkspace', () => {
    const ws = '/tmp/openpi-test-ws'
    const tmp = '/tmp/openpi-test-sb'
    const roProfile = buildMacosSeatbeltProfile({
      workspacePath: ws,
      sandboxTmpDir: tmp,
      homeDir: '/Users/tester',
      gitDirs: [],
      hardProtectedRoots: [],
      readOnlyWorkspace: true,
    })
    const rwProfile = buildMacosSeatbeltProfile({
      workspacePath: ws,
      sandboxTmpDir: tmp,
      homeDir: '/Users/tester',
      gitDirs: [],
      hardProtectedRoots: [],
      readOnlyWorkspace: false,
    })

    const canonicalWs = canonicalizeLocalPath(ws)
    const canonicalTmp = canonicalizeLocalPath(tmp)
    // Workspace is present in writable rules when RW, and explicitly denied writes when RO
    expect(rwProfile).toContain(`(allow file-write* (subpath "${canonicalWs}")`)
    expect(roProfile).not.toContain(`(allow file-write* (subpath "${canonicalWs}")`)
    expect(roProfile).toContain(
      `(deny file-write* file-link file-clone (subpath "${canonicalWs}"))`
    )
    expect(roProfile).toContain(`(subpath "${canonicalTmp}")`)
  })

  it('preserves tool_search modelTools entries across plan, execute, and disable without leaking OrchestratorDoc', async () => {
    const raw = await Harness.open(
      new MemoryStorage(),
      { models: createModels(), registry: createRegistry() },
      BACKGROUND_CONTEXT
    )
    try {
      const conv = await raw.createConversation(
        { ownership: { kind: 'ownerless' } },
        BACKGROUND_CONTEXT
      )
      await raw.commit(async (tx) => {
        const agent = await tx.doc(AgentDoc, conv.id)
        agent.modelTools = { add: ['mcp__github__search'], remove: ['legacy_tool'] }
        await updatePhaseModelTools(tx, conv.id, 'plan', true)
      }, BACKGROUND_CONTEXT)
      expect((await raw.snapshot(AgentDoc, conv.id, BACKGROUND_CONTEXT))?.modelTools).toEqual({
        add: ['mcp__github__search', 'exit_plan_mode'],
        remove: [
          'legacy_tool',
          'write',
          'edit',
          'subagent_spawn',
          'subagent_message',
          'enter_plan_mode',
        ],
      })

      await raw.commit(async (tx) => {
        await updatePhaseModelTools(tx, conv.id, 'execute', true)
      }, BACKGROUND_CONTEXT)
      expect((await raw.snapshot(AgentDoc, conv.id, BACKGROUND_CONTEXT))?.modelTools).toEqual({
        add: ['mcp__github__search', 'enter_plan_mode'],
        remove: ['legacy_tool', 'exit_plan_mode'],
      })

      await raw.commit(async (tx) => {
        await updatePhaseModelTools(tx, conv.id, 'plan', false)
      }, BACKGROUND_CONTEXT)
      expect((await raw.snapshot(AgentDoc, conv.id, BACKGROUND_CONTEXT))?.modelTools).toEqual({
        add: ['mcp__github__search'],
        remove: ['legacy_tool'],
      })

      await raw.commit(async (tx) => {
        const agent = await tx.doc(AgentDoc, conv.id)
        agent.modelTools = { add: ['exit_plan_mode'], remove: ['write'] }
        await updatePhaseModelTools(tx, conv.id, 'plan', false)
      }, BACKGROUND_CONTEXT)
      expect(
        (await raw.snapshot(AgentDoc, conv.id, BACKGROUND_CONTEXT))?.modelTools
      ).toBeUndefined()
      expect(
        await raw.snapshot(OrchestratorDoc, conversationIdOf(Number(conv.id)), BACKGROUND_CONTEXT)
      ).toBeUndefined()
    } finally {
      await raw.close(BACKGROUND_CONTEXT)
    }
  })
})
