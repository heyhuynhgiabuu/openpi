import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable/storage/memory'
import type { Conversation, Harness } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import {
  openTrackedConversation,
  type TrackedConversation,
} from '../electron/pi/durable/multiHarnessOps'

describe('multiHarnessOps ordering, requestId idempotency, and workspace trust', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('registers the conversation strictly BEFORE calling harness.resume()', async () => {
    const order: string[] = []
    const fakeConv = { id: 42 as Conversation['id'] } as Conversation
    const fakeHarness = {
      conversation: vi.fn(async () => fakeConv),
      resume: vi.fn(() => {
        order.push('resume')
      }),
    } as unknown as Harness
    const tracked = new Map<number, TrackedConversation>()
    const register = vi.fn((conv: Conversation, cwd: string, branches?: Conversation[]) => {
      order.push('register')
      const entry = {
        conversation: conv,
        cwd,
        branches: branches ?? [conv],
        queued: {} as TrackedConversation['queued'],
        abortGeneration: 0,
      }
      tracked.set(Number(conv.id), entry)
      return entry
    })

    await openTrackedConversation(
      fakeHarness,
      tracked,
      { conversationId: 42, cwd: '/tmp/ws' },
      register,
      BACKGROUND_CONTEXT
    )

    expect(order).toEqual(['register', 'resume'])
    expect(tracked.has(42)).toBe(true)
  })

  it('deduplicates prompt submissions sharing the same deterministic requestId', async () => {
    const faux = fauxProvider()
    let modelCalls = 0
    faux.setResponses([
      () => {
        modelCalls += 1
        return fauxAssistantMessage([fauxText('single-reply')])
      },
      () => {
        modelCalls += 1
        return fauxAssistantMessage([fauxText('duplicate-should-not-run')])
      },
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const storage = new MemoryStorage()
    const harness = await openMultiDurableHarness({
      storage,
      models,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
    })
    try {
      const created = await harness.createConversation({
        cwd: '/tmp/ws',
        model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      })
      const r1 = await harness.prompt(created.conversationId, 'hello', 'idempotent-req-1')
      const r2 = await harness.prompt(created.conversationId, 'hello', 'idempotent-req-1')
      expect(r1).toEqual({ status: 'done', answerText: 'single-reply' })
      expect(r2).toEqual({ status: 'done', answerText: 'single-reply' })
      expect(modelCalls).toBe(1)
    } finally {
      await harness.close()
    }
  })

  it('wires real workspace path and persisted trust state in multiHarnessSetup', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-trust-'))
    tempDirs.push(root)
    const agentDir = path.join(root, 'agent')
    const workspace = path.join(root, 'workspace')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.mkdirSync(path.join(workspace, '.pi', 'agents'), { recursive: true })
    fs.writeFileSync(
      path.join(workspace, '.pi', 'agents', 'project-auditor.md'),
      '---\nname: project-auditor\ndescription: Project only\nreadonly: true\n---\nAudit project.\n'
    )
    fs.writeFileSync(path.join(workspace, '.pi', 'mcp.json'), JSON.stringify({ mcpServers: {} }))

    let trusted = false
    const faux = fauxProvider()
    const models = createModels()
    models.setProvider(faux.provider)
    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      userAgentDir: agentDir,
      initialWorkspacePath: workspace,
      isWorkspaceTrusted: (cwd) => cwd === workspace && trusted,
      useLocalDaemon: false,
      codemode: false,
    })
    try {
      // Untrusted by default: emits clear diagnostic warning when project .pi config is present.
      expect(harness.diagnostics().some((d) => d.message.includes('is untrusted'))).toBe(true)

      // Flipping persisted trust and calling syncWorkspaceTrust reconciles cleanly.
      trusted = true
      await harness.syncWorkspaceTrust(workspace)
      const conv = await harness.createConversation({
        cwd: workspace,
        model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      })
      expect(conv.cwd).toBe(workspace)
    } finally {
      await harness.close()
    }
  })
})
