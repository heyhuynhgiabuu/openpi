import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type TranscriptContext,
} from '@earendil-works/pi-ai'
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  hook,
  ToolTask,
} from '@earendil-works/pi-durable'
import { obj } from '@earendil-works/pi-schema'
import { afterEach, describe, expect, it } from 'vitest'
import { conversationIdOf } from '../electron/pi/durable/ids'
import { createOrchestratorExtension } from '../electron/pi/durable/orchestrator'
import { isStrictlyReadOnlyBash } from '../electron/pi/durable/orchestratorBashGuard'
import { OrchestratorDoc } from '../electron/pi/durable/orchestratorDoc'
import { setConversationOrchestrator } from '../electron/pi/durable/orchestratorHarnessOps'
import {
  buildMacosSeatbeltProfile,
  MACOS_SANDBOX_EXEC_PATH,
} from '../electron/services/macosSandbox'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'

const dirs: string[] = []
const ctx = BACKGROUND_CONTEXT

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop()
    if (d) rmSync(d, { recursive: true, force: true })
  }
})

function offeredToolNames(transcript: TranscriptContext): string[] {
  const active = new Set<string>()
  for (const msg of transcript.messages) {
    if (msg.role !== 'system') continue
    for (const removed of msg.toolsRemoved ?? []) active.delete(removed.name)
    for (const added of msg.toolsAdded ?? []) active.add(added.name)
  }
  return [...active]
}

describe('Orchestrator security hardening (bash guard, Seatbelt kernel oracle & crash replay)', () => {
  it('blocks env-var prefixes, custom binary paths, line continuations, ANSI-C quotes, and mutating flags', () => {
    for (const allowed of [
      '/usr/bin/git status',
      '/bin/ls -la',
      'fd ts src',
      'rg foo src',
      'uniq -c src/a.ts',
      'uniq -f 1 src/a.ts',
      'sort -u src/a.ts',
      'tree -L 2 src',
      "printf '%s\\n' hello",
      "printf -- '-hello\\n'",
    ]) {
      expect(isStrictlyReadOnlyBash(allowed), `expected allowed: ${allowed}`).toBe(true)
    }

    for (const bypass of [
      'GIT_EXTERNAL_DIFF="sh -c touch pwned" git diff',
      'GIT_PAGER="touch pwned" git log',
      'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0="touch pwned" git status',
      'LD_PRELOAD=/tmp/evil.so ls',
      'PATH=/tmp/evil ls',
      'fd . -x rm -rf {}',
      'fd . --exec sh',
      'fd . -X sh',
      'fdfind . -x rm',
      'rg --pre /bin/sh foo bar',
      'rg --pre=/bin/sh foo bar',
      'rg --pre-glob "*.ts" foo bar',
      './evil/ls',
      '/tmp/evil/cat',
      '/bin/../tmp/evil/ls',
      'uniq in.txt out.txt',
      'uniq -c in.txt out.txt',
      'sort -uo target.txt src.txt',
      'sort -ro target.txt src.txt',
      'sort --compress-program=sh src.txt',
      'sort --o=/tmp/pwned /dev/null',
      'sort --out=/tmp/pwned /dev/null',
      'sort --co=sh /dev/null',
      'tree -o pwned.txt',
      'tree -Lo pwned.txt',
      'git -C /tmp/evil status',
      'git --git-dir=/tmp/evil status',
      'git --work-tree=/tmp/evil status',
      'git diff --out=/tmp/pwned',
      'printf -v PATH /tmp/evil && ls',
      'echo "$\\\n(touch /tmp/pwned)"',
      'find . -\\\nexec sh -c "touch /tmp/pwned" \\;',
      "find . $'\\x2dexec' sh -c 'touch /tmp/pwned' \\;",
      'find /dev/null -e"$X"xec echo pwned \\;',
      'find /dev/null "${F:--exec}" echo pwned \\;',
      'rg "${F:---pre}" /bin/sh foo bar',
      'fd . "${F:--x}" sh',
      'sort "${F:--o}" /tmp/pwned /dev/null',
      'git diff "${F:---output=/tmp/pwned}"',
      'file -C',
      'file --compile',
    ]) {
      expect(isStrictlyReadOnlyBash(bypass), `expected blocked: ${bypass}`).toBe(false)
    }
  })

  it.skipIf(process.platform !== 'darwin' || !existsSync(MACOS_SANDBOX_EXEC_PATH))(
    'kernel-enforces readOnlyWorkspace under /tmp via sandbox-exec while keeping sandboxTmpDir writable',
    () => {
      const root = mkdtempSync(path.join(tmpdir(), 'openpi-orch-sb-'))
      dirs.push(root)
      const ws = path.join(root, 'ws')
      const sbTmp = path.join(root, 'sb-tmp')
      mkdirSync(ws, { recursive: true })
      mkdirSync(sbTmp, { recursive: true })
      const profile = buildMacosSeatbeltProfile({
        workspacePath: ws,
        sandboxTmpDir: sbTmp,
        gitDirs: [],
        hardProtectedRoots: [],
        readOnlyWorkspace: true,
      })

      const wsTarget = path.join(ws, 'pwned.txt')
      const blocked = spawnSync(
        MACOS_SANDBOX_EXEC_PATH,
        ['-p', profile, '/bin/sh', '-c', `touch "${wsTarget}"`],
        { encoding: 'utf8' }
      )
      expect(blocked.status).not.toBe(0)
      expect(existsSync(wsTarget)).toBe(false)

      const tmpTarget = path.join(sbTmp, 'ok.txt')
      const allowed = spawnSync(
        MACOS_SANDBOX_EXEC_PATH,
        ['-p', profile, '/bin/sh', '-c', `touch "${tmpTarget}"`],
        { encoding: 'utf8' }
      )
      expect(allowed.status).toBe(0)
      expect(existsSync(tmpTarget)).toBe(true)
    }
  )

  it('replays exit_plan_mode idempotently after a crash between execute commit and ToolTask settlement', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'openpi-orch-crash-'))
    dirs.push(root)
    const db1Path = path.join(root, 'run1.sqlite')
    const crashCopyPath = path.join(root, 'crashed.sqlite')

    const makeDummyEdit = () =>
      defineExtension({
        name: 'test.dummy-edit',
        tools: [
          defineTool({
            name: 'edit',
            description: 'Dummy edit',
            parameters: obj({}),
            execute: async () => ({ output: [{ type: 'text', text: 'edited' }] }),
          }),
        ],
      })

    const makeModels = () => {
      const models = createModels()
      const faux = fauxProvider({
        provider: 'faux',
        models: [
          { id: 'planner-model', name: 'Planner Pro', reasoning: true },
          { id: 'executor-model', name: 'Executor Fast', reasoning: true },
        ],
      })
      models.setProvider(faux.provider)
      return { models, faux }
    }

    // Run #1: capture SQLite snapshot in afterTool after commit, before ToolTask settles.
    const u1 = await openUnifiedDatabase(db1Path)
    let snapshotted = false
    let convIdNum = 0
    try {
      const { models, faux } = makeModels()
      const reg1 = createRegistry()
      reg1.install(makeDummyEdit())
      reg1.install(createOrchestratorExtension())
      reg1.install(
        defineExtension({
          name: 'test.crash-snapshot',
          hooks: [
            hook(ToolTask, {
              afterTool: async (call) => {
                if (call.name === 'exit_plan_mode' && !snapshotted) {
                  snapshotted = true
                  u1.db.exec(`VACUUM INTO '${crashCopyPath.replace(/'/g, "''")}'`)
                }
                return undefined
              },
            }),
          ],
        })
      )
      const h1 = await Harness.open(u1.storage, { models, registry: reg1 }, ctx)
      try {
        const conv = await h1.createConversation(
          {
            ownership: { kind: 'ownerless' },
            agent: { model: { provider: 'faux', modelId: 'planner-model' }, cwd: root },
          },
          ctx
        )
        convIdNum = Number(conv.id)
        await setConversationOrchestrator(
          h1,
          models,
          convIdNum,
          {
            enabled: true,
            planner: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'high' },
            executor: { provider: 'faux', modelId: 'executor-model', thinkingLevel: 'low' },
          },
          ctx
        )
        faux.setResponses([
          () =>
            fauxAssistantMessage(
              [fauxToolCall('exit_plan_mode', { plan: 'Step 1: ship cleanly.' })],
              {
                stopReason: 'toolUse',
              }
            ),
          () => fauxAssistantMessage([fauxText('Run 1 completed.')]),
        ])
        await h1.commit((tx) => conv.admit(tx, { type: 'input', content: 'Build it' }), ctx)
        await h1.waitForIdle(ctx)
        expect(snapshotted).toBe(true)
      } finally {
        await h1.close(ctx)
      }
    } finally {
      u1.close()
    }

    // Run #2: reopen crashed copy and verify idempotent replay + execute tools sync.
    const u2 = await openUnifiedDatabase(crashCopyPath)
    const recoveredRequests: Array<{ modelId: string; tools: string[]; toolResults: string[] }> = []
    try {
      const { models, faux } = makeModels()
      faux.setResponses([
        (transcript, _opts, _state, model) => {
          const toolResults = transcript.messages
            .filter((m) => m.role === 'toolResult')
            .map((m) => JSON.stringify(m.content))
          recoveredRequests.push({
            modelId: model.id,
            tools: offeredToolNames(transcript),
            toolResults,
          })
          return fauxAssistantMessage([fauxText('Recovered and executed.')])
        },
      ])
      const reg2 = createRegistry()
      reg2.install(makeDummyEdit())
      reg2.install(createOrchestratorExtension())
      const h2 = await Harness.open(u2.storage, { models, registry: reg2 }, ctx)
      try {
        await h2.waitForIdle(ctx)
        expect(recoveredRequests).toHaveLength(1)
        expect(recoveredRequests[0]?.modelId).toBe('executor-model')
        expect(recoveredRequests[0]?.tools).toContain('enter_plan_mode')
        expect(recoveredRequests[0]?.tools).toContain('edit')
        expect(recoveredRequests[0]?.tools).not.toContain('exit_plan_mode')
        expect(recoveredRequests[0]?.toolResults.join('\n')).toContain('Step 1: ship cleanly.')
        expect(recoveredRequests[0]?.toolResults.join('\n')).not.toContain('not currently in plan')

        const conv2 = await h2.conversation(conversationIdOf(convIdNum), ctx)
        expect(conv2).toBeDefined()
        if (conv2) {
          const orchAfter = await h2.snapshot(OrchestratorDoc, conv2.id, ctx)
          expect(orchAfter?.phase).toBe('plan')
        }
      } finally {
        await h2.close(ctx)
      }
    } finally {
      u2.close()
    }
  })
})
