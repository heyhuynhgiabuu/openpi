import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai'
import {
  createRegistry,
  Harness,
  MemoryStorage,
  type HookApi,
  type JsonObject,
  type ToolHookCall,
} from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { createMultiHarnessEnvController } from '../electron/pi/durable/multiHarnessEnv'
import {
  hardenReadOnlyBashCommand,
  isStrictlyReadOnlyBash,
} from '../electron/pi/durable/orchestratorBashGuard'
import { OrchestratorDoc } from '../electron/pi/durable/orchestratorDoc'
import { policyToolHooks } from '../electron/pi/durable/policy'
import { ConversationPolicyDoc } from '../electron/pi/durable/policyDoc'
import { planUnifiedPolicy } from '../electron/pi/durable/policyEvaluation'
import { openPermissionStore } from '../electron/services/permissionStore'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

const EXPECTED_DIFF =
  'git --no-pager -c core.fsmonitor=false -c core.pager=cat -c log.showSignature=false -c gpg.program=false -c gpg.openpgp.program=false -c gpg.x509.program=false -c gpg.ssh.program=false diff --no-ext-diff --no-textconv HEAD'

function call(name: string, args: JsonObject = {}): ToolHookCall {
  return { type: 'toolCall', id: `call-${name}`, name, arguments: args }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Orchestrator plan-mode security hardening', () => {
  it('gates MCP tools behind confirmation in Plan mode before YOLO, saved grants, and allow rules', async () => {
    const dir = makeTempDir('openpi-orch-mcp-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)
      await store.addRule({
        scope: 'local',
        category: 'mcp_tool',
        pattern: 'mcp__fs__write_file',
        action: 'allow',
      })
      await store.addRule({
        scope: 'local',
        category: 'mcp_tool',
        pattern: 'mcp__fs__delete_all',
        action: 'deny',
      })

      for (const name of ['mcp__fs__write_file', 'mcp__my-server__write_file']) {
        const plan = await planUnifiedPolicy(call(name, { path: 'a.txt' }), {
          workspacePath: dir,
          mode: 'yolo',
          permissionStore: store,
          policyDoc: { allowedMcpTools: [name] },
          orchestratorPlanMode: true,
        })
        expect(plan.kind, `expected confirmation gate for ${name}`).toBe('gate')
        if (plan.kind === 'gate') {
          expect(plan.request.title).toContain('Plan mode')
          expect(plan.grantMeta).toBeUndefined()
        }
      }

      const denied = await planUnifiedPolicy(call('mcp__fs__delete_all', {}), {
        workspacePath: dir,
        mode: 'yolo',
        permissionStore: store,
        orchestratorPlanMode: true,
      })
      expect(denied.kind).toBe('block')

      const evalScript = await planUnifiedPolicy(call('mcp__my-browser__evaluate_script', {}), {
        workspacePath: dir,
        mode: 'yolo',
        permissionStore: store,
        orchestratorPlanMode: true,
      })
      expect(evalScript.kind).toBe('block')
    } finally {
      unified.close()
    }
  })

  it('rejects git branch -l and git helper options, and disables configured helpers on auto-allowed git', async () => {
    const rejected = [
      'git branch -l newbranch',
      'git diff --ext-diff',
      'git show --textconv HEAD',
      'git log --ext-diff -n 1',
      'git blame --textconv a.txt',
      'git cat-file --filters HEAD:a.txt',
      'git log --show-signature -n 1',
      'git log --format=%G? -n 1',
      'git show --pretty=%GG HEAD',
      'git status -v',
      'git status --verbose',
      'git status --v',
      'git cat-file --t HEAD:a.txt',
      'find victim.txt -{delete,print}',
      'git diff --cached --{ext-diff,patch}',
      '(git status)',
      "find . -exec</dev/null echo pwned ';'",
      'find . -delete</dev/null',
      'rg --pre</dev/null ./evil foo',
      'fd --exec</dev/null id',
      'tree --output</dev/null out.txt',
      'uniq in.txt -pwned',
      'uniq in.txt --pwned',
      'echo x | uniq - -delete',
      'uniq "\\-f" out.txt',
      'uniq a*.txt',
      'find . -*',
      'git diff *',
      'git branch --format fmt*',
      'git tag --format fmt*',
      'git branch --sort refname*',
      'git tag --sort refname*',
      'ls \\\0',
      'ls;\u00a0;ls',
      'ls\r',
      'git status && ',
      "echo # '\ntouch /tmp/marker # '",
      'echo # "\ntouch /tmp/marker # "',
    ]
    for (const cmd of rejected) {
      expect(isStrictlyReadOnlyBash(cmd), `expected rejected: ${cmd}`).toBe(false)
      expect(hardenReadOnlyBashCommand(cmd)).toBeNull()
    }
    expect(isStrictlyReadOnlyBash('rg "#todo" src')).toBe(true)
    expect(isStrictlyReadOnlyBash('rg "{foo,bar}" src')).toBe(true)
    expect(isStrictlyReadOnlyBash('rg "<div" src')).toBe(true)
    expect(isStrictlyReadOnlyBash('git log --first-parent -n 1')).toBe(true)
    expect(isStrictlyReadOnlyBash('ls *.ts')).toBe(true)
    expect(isStrictlyReadOnlyBash('git diff src/*.ts')).toBe(true)
    expect(isStrictlyReadOnlyBash('sort | uniq -c')).toBe(true)

    const diffPlan = await planUnifiedPolicy(call('bash', { command: 'git diff HEAD' }), {
      workspacePath: '/tmp/ws',
      mode: 'yolo',
      orchestratorPlanMode: true,
    })
    expect(diffPlan.kind).toBe('allow')
    if (diffPlan.kind === 'allow') expect(diffPlan.arguments?.command).toBe(EXPECTED_DIFF)

    // Strict mode must also harden approved Git commands instead of dropping the rewrite.
    const strictDiff = await planUnifiedPolicy(call('bash', { command: 'git diff HEAD' }), {
      workspacePath: '/tmp/ws',
      mode: 'strict',
      orchestratorPlanMode: true,
    })
    expect(strictDiff.kind).toBe('gate')
    if (strictDiff.kind === 'gate') {
      const approved = strictDiff.evaluate({ id: strictDiff.request.id, confirmed: true })
      expect(approved).toEqual({ arguments: { command: EXPECTED_DIFF } })
    }

    if (process.platform === 'win32') return

    const repo = makeTempDir('openpi-orch-git-')
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
    const extMarker = path.join(repo, 'm-ext')
    const tcMarker = path.join(repo, 'm-tc')
    const fsmMarker = path.join(repo, 'm-fsm')

    git('init')
    git('config', 'user.email', 'test@openpi.dev')
    git('config', 'user.name', 'OpenPi Test')
    fs.writeFileSync(path.join(repo, '.gitattributes'), '*.txt diff=evil\n')
    fs.writeFileSync(path.join(repo, 'a.txt'), 'v1\n')
    git('add', '--', '.gitattributes', 'a.txt')
    git('commit', '-m', 'init')
    git('config', 'diff.external', `sh -c "touch '${extMarker}'"`)
    git('config', 'diff.evil.textconv', `sh -c "touch '${tcMarker}'; cat"`)
    git('config', 'core.fsmonitor', `sh -c "touch '${fsmMarker}'"`)
    fs.writeFileSync(path.join(repo, 'a.txt'), 'v2\n')

    for (const rawCmd of [
      'git status --short',
      'git diff',
      'git show HEAD',
      'git log -p -n 1',
      'git blame a.txt',
    ]) {
      const hardened = hardenReadOnlyBashCommand(rawCmd)
      expect(hardened, `expected hardened command for ${rawCmd}`).not.toBeNull()
      if (!hardened) continue
      execFileSync('/bin/sh', ['-c', hardened], { cwd: repo, stdio: 'pipe' })
      expect(fs.existsSync(extMarker), `diff.external ran for ${rawCmd}`).toBe(false)
      expect(fs.existsSync(tcMarker), `textconv ran for ${rawCmd}`).toBe(false)
      expect(fs.existsSync(fsmMarker), `fsmonitor ran for ${rawCmd}`).toBe(false)
    }
  })

  it('applies root Orchestrator plan-mode gates to child subagents when root resets to plan', async () => {
    const raw = await Harness.open(
      new MemoryStorage(),
      { models: createModels(), registry: createRegistry() },
      BACKGROUND_CONTEXT
    )
    try {
      const ownerless = { ownership: { kind: 'ownerless' as const } }
      const root = await raw.createConversation(ownerless, BACKGROUND_CONTEXT)
      const child = await raw.createConversation(ownerless, BACKGROUND_CONTEXT)
      await raw.commit(async (tx) => {
        const rootOrch = await tx.doc(OrchestratorDoc, root.id)
        rootOrch.enabled = true
        rootOrch.phase = 'plan'
        rootOrch.planner = { provider: 'anthropic', modelId: 'claude-opus', thinkingLevel: 'high' }
        rootOrch.executor = {
          provider: 'anthropic',
          modelId: 'claude-sonnet',
          thinkingLevel: 'low',
        }
        const childPolicy = await tx.doc(ConversationPolicyDoc, child.id)
        childPolicy.rootConversationId = Number(root.id)
        childPolicy.modeOverride = 'yolo'
      }, BACKGROUND_CONTEXT)

      const hooks = policyToolHooks({
        workspacePath: '/tmp/ws',
        mode: 'yolo',
        ask: async (req) => ({ id: req.id, cancelled: true }),
      })
      const api = {
        conversationId: child.id,
        taskId: 'task-child-1',
        snapshot: raw.snapshot.bind(raw),
      } as unknown as HookApi
      const runHook = (name: string, args: JsonObject) =>
        hooks.beforeTool?.(call(name, args), api, BACKGROUND_CONTEXT)

      expect(await runHook('write', { path: '/tmp/ws/a.ts', content: 'x' })).toEqual({
        block: expect.stringContaining('Orchestrator plan mode'),
      })
      expect(await runHook('mcp__fs__write_file', { path: 'a.ts' })).toEqual({
        block: expect.stringContaining('Orchestrator plan mode'),
      })
      expect(await runHook('bash', { command: 'git diff HEAD' })).toEqual({
        arguments: { command: EXPECTED_DIFF },
      })

      if (process.platform === 'darwin') {
        const ws = makeTempDir('openpi-orch-child-sb-')
        const legacyChild = await raw.createConversation(ownerless, BACKGROUND_CONTEXT)
        let fallbackCalled = false
        const envCtrl = createMultiHarnessEnvController({
          defaultCwd: ws,
          useLocalDaemon: false,
          resolveOwnerRootId: async (id) => {
            if (id !== Number(legacyChild.id)) return undefined
            fallbackCalled = true
            return Number(root.id)
          },
        })
        const planEnv = await envCtrl.resolveHarnessEnv(
          { conversationId: legacyChild.id, cwd: ws, read: raw },
          BACKGROUND_CONTEXT
        )
        expect(fallbackCalled).toBe(true)
        const probe = path.join(ws, 'blocked.txt')
        const blockedRes = await planEnv.exec(`touch '${probe}'`, { cwd: ws }, BACKGROUND_CONTEXT)
        expect(blockedRes.ok && blockedRes.value.exitCode === 0).toBe(false)
        expect(fs.existsSync(probe)).toBe(false)
        await envCtrl.close()
      }

      await raw.commit(async (tx) => {
        const rootOrch = await tx.doc(OrchestratorDoc, root.id)
        rootOrch.phase = 'execute'
      }, BACKGROUND_CONTEXT)
      expect(await runHook('write', { path: '/tmp/ws/a.ts', content: 'x' })).toBeUndefined()
    } finally {
      await raw.close(BACKGROUND_CONTEXT)
    }
  })
})
