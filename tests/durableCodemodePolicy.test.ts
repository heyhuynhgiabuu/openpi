import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import {
  Harness,
  MemoryStorage,
  ToolTask,
  createRegistry,
  defineExtension,
  defineTool,
  hook,
} from '@earendil-works/pi-durable'
import { createCodemodeExtension } from '@earendil-works/pi-durable/codemode'
import { obj, str } from '@earendil-works/pi-schema'
import { policyToolHooks } from '../electron/pi/durable/policy'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../src/lib/extensionUiTypes'

/**
 * The evaluate_script desktop-policy gate must fire for calls issued from inside a codemode
 * script too — those are nested `ToolTask`s (`kind: "nested"`), which run the same `beforeTool`
 * hooks as model-issued calls. This stands up the real registry wiring (policy extension +
 * codemode QuickJS sandbox + a fake MCP-named tool) and proves both paths.
 */

const TOOL = 'mcp__fake__evaluate_script'
const dirs: string[] = []

function makeEnv(): { agentDir: string; workspace: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-cmp-'))
  dirs.push(root)
  const agentDir = path.join(root, 'agent')
  const workspace = path.join(root, 'workspace')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  return { agentDir, workspace }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

async function openWithPolicy(options: {
  ask: (req: ExtensionUiRequest) => Promise<ExtensionUiResponse>
  workspace: string
}) {
  const execute = vi.fn(async (args: { function: string }) => ({
    output: [{ type: 'text' as const, text: `evaluated:${args.function}` }],
  }))
  const fakeTool = defineTool({
    name: TOOL,
    description: 'fake browser evaluate_script',
    parameters: obj({ function: str() }),
    execute,
  })
  const registry = createRegistry()
  registry.install(
    defineExtension({
      name: 'openpi.policy',
      hooks: [
        hook(ToolTask, policyToolHooks({ workspacePath: options.workspace, ask: options.ask })),
      ],
    })
  )
  registry.install(defineExtension({ name: 'fake.mcp', tools: [fakeTool] }))
  const sandbox = new CodemodeSandbox()
  registry.install(createCodemodeExtension({ sandbox }))

  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT)
  const model = faux.getModel()
  const root = await harness.root(BACKGROUND_CONTEXT, {
    agent: { model: { provider: model.provider, modelId: model.id }, cwd: options.workspace },
  })
  return {
    faux,
    execute,
    async prompt(text: string) {
      const submission = await root.submit({ type: 'input', content: text }, BACKGROUND_CONTEXT)
      return submission.wait(BACKGROUND_CONTEXT)
    },
    async close() {
      await harness.close(BACKGROUND_CONTEXT).catch(() => undefined)
      await sandbox.close().catch(() => undefined)
    },
  }
}

function scriptCallingTool(code: string) {
  return [
    () =>
      fauxAssistantMessage([fauxToolCall('codemode', { code })], {
        stopReason: 'toolUse' as const,
      }),
    () => fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' as const }),
  ]
}

describe('evaluate_script gate through codemode nested calls', () => {
  it('a denied ask keeps the tool from running inside a script', async () => {
    const { workspace } = makeEnv()
    const asked: ExtensionUiRequest[] = []
    const deny = vi.fn(async (req: ExtensionUiRequest) => {
      asked.push(req)
      return { id: req.id, confirmed: false }
    })
    const env = await openWithPolicy({ ask: deny, workspace })
    try {
      env.faux.setResponses(
        scriptCallingTool(`const r = await tools.${TOOL}({ function: "1 + 1" }); return String(r);`)
      )
      const settled = await env.prompt('run the script')
      expect(settled.status).toBe('done')
      expect(asked).toHaveLength(1)
      expect(asked[0]?.method).toBe('confirm')
      expect(asked[0]?.title).toContain('JavaScript')
      expect(env.execute).not.toHaveBeenCalled()
    } finally {
      await env.close()
    }
  })

  it('an approved ask runs the tool exactly once inside a script', async () => {
    const { workspace } = makeEnv()
    const approve = vi.fn(async (req: ExtensionUiRequest) => ({ id: req.id, confirmed: true }))
    const env = await openWithPolicy({ ask: approve, workspace })
    try {
      env.faux.setResponses(
        scriptCallingTool(`return String(await tools.${TOOL}({ function: "2 + 2" }));`)
      )
      const settled = await env.prompt('run the script')
      expect(settled.status).toBe('done')
      expect(env.execute).toHaveBeenCalledTimes(1)
    } finally {
      await env.close()
    }
  })

  it('the same gate applies to a direct (non-codemode) call', async () => {
    const { workspace } = makeEnv()
    const deny = vi.fn(async (req: ExtensionUiRequest) => ({ id: req.id, confirmed: false }))
    const env = await openWithPolicy({ ask: deny, workspace })
    try {
      env.faux.setResponses([
        () =>
          fauxAssistantMessage([fauxToolCall(TOOL, { function: '3' })], {
            stopReason: 'toolUse' as const,
          }),
        () => fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' as const }),
      ])
      const settled = await env.prompt('call the tool')
      expect(settled.status).toBe('done')
      expect(deny).toHaveBeenCalledOnce()
      expect(env.execute).not.toHaveBeenCalled()
    } finally {
      await env.close()
    }
  })
})
