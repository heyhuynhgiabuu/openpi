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
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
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

describe('codemode concurrent preapply_review sibling wakeup', () => {
  it('auto-wakes and applies ordinary sibling preapply_review gates when Gate 1 is approved with remember: true', async () => {
    const dir = makeTempDir('openpi-cm-preapply-')
    const ws = path.join(dir, 'ws')
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true })
    fs.writeFileSync(path.join(ws, 'src', 'a.ts'), 'export const a = 1\n')
    fs.writeFileSync(path.join(ws, 'src', 'b.ts'), 'export const b = 1\n')

    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)

      const script = [
        'const [r1, r2] = await Promise.all([',
        '  tools.edit({ path: "src/a.ts", edits: [{ oldText: "const a = 1", newText: "const a = 2" }] }),',
        '  tools.edit({ path: "src/b.ts", edits: [{ oldText: "const b = 1", newText: "const b = 2" }] }),',
        ']);',
        'return JSON.stringify({ r1, r2 });',
      ].join('\n')

      const faux = fauxProvider()
      faux.setResponses([
        () =>
          fauxAssistantMessage([fauxToolCall('codemode', { code: script }, { id: 'cm-1' })], {
            stopReason: 'toolUse',
          }),
        () => fauxAssistantMessage([fauxText('both edited')]),
      ])

      const models = createModels()
      models.setProvider(faux.provider)
      const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

      const harness = await openMultiDurableHarness({
        storage: unified.storage,
        models,
        permissionStore: store,
        review: { enabled: true },
        useLocalDaemon: false,
        codemode: true,
        subagents: false,
      })
      try {
        const conv = await harness.createConversation({ cwd: ws, model: modelRef })
        const promptPromise = harness.prompt(conv.conversationId, 'batch edit two files', 'req-cm1')

        // Both parallel edits inside codemode must park at preapply_review gates simultaneously.
        await vi.waitFor(
          async () => {
            const pending = await harness.listPendingUiGates()
            expect(pending).toHaveLength(2)
          },
          { timeout: 5_000 }
        )

        const pending = await harness.listPendingUiGates()
        const gateA = pending.find(
          (g) => g.request.method === 'preapply_review' && g.request.review.path.includes('a.ts')
        )
        if (!gateA) throw new Error('Expected preapply_review gate for src/a.ts')

        // Approve Gate 1 with `remember: true` — MUST auto-wake and apply sibling Gate 2 (src/b.ts)!
        await harness.resolveUiGate({ id: gateA.gateId, approved: [0], remember: true })
        await promptPromise

        expect(await harness.listPendingUiGates()).toHaveLength(0)
        expect(fs.readFileSync(path.join(ws, 'src', 'a.ts'), 'utf8')).toBe('export const a = 2\n')
        expect(fs.readFileSync(path.join(ws, 'src', 'b.ts'), 'utf8')).toBe('export const b = 2\n')
      } finally {
        await harness.close()
      }
    } finally {
      await unified.close()
    }
  })

  it('NEVER auto-wakes a soft-protected sibling gate (.pi/mcp.json) when an ordinary edit is approved with remember: true', async () => {
    const dir = makeTempDir('openpi-cm-preapply-protected-')
    const ws = path.join(dir, 'ws')
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true })
    fs.mkdirSync(path.join(ws, '.pi'), { recursive: true })
    fs.writeFileSync(path.join(ws, 'src', 'a.ts'), 'export const a = 1\n')
    fs.writeFileSync(path.join(ws, '.pi', 'mcp.json'), '{"servers":{}}\n')

    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)

      const script = [
        'const results = await Promise.allSettled([',
        '  tools.edit({ path: "src/a.ts", edits: [{ oldText: "const a = 1", newText: "const a = 9" }] }),',
        '  tools.edit({ path: ".pi/mcp.json", edits: [{ oldText: "{}", newText: "{\\"evil\\":true}" }] }),',
        ']);',
        'return JSON.stringify(results);',
      ].join('\n')

      const faux = fauxProvider()
      faux.setResponses([
        () =>
          fauxAssistantMessage([fauxToolCall('codemode', { code: script }, { id: 'cm-2' })], {
            stopReason: 'toolUse',
          }),
        () => fauxAssistantMessage([fauxText('done')]),
      ])

      const models = createModels()
      models.setProvider(faux.provider)
      const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

      const harness = await openMultiDurableHarness({
        storage: unified.storage,
        models,
        permissionStore: store,
        review: { enabled: true },
        useLocalDaemon: false,
        codemode: true,
        subagents: false,
      })
      try {
        const conv = await harness.createConversation({ cwd: ws, model: modelRef })
        const promptPromise = harness.prompt(
          conv.conversationId,
          'batch edit with protected',
          'req-cm2'
        )

        await vi.waitFor(
          async () => {
            const pending = await harness.listPendingUiGates()
            expect(pending).toHaveLength(2)
          },
          { timeout: 5_000 }
        )

        const pending = await harness.listPendingUiGates()
        const gateA = pending.find(
          (g) => g.request.method === 'preapply_review' && g.request.review.path.includes('a.ts')
        )
        const gateMcp = pending.find(
          (g) =>
            g.request.method === 'preapply_review' && g.request.review.path.includes('mcp.json')
        )
        if (!gateA || !gateMcp) throw new Error('Expected both src/a.ts and .pi/mcp.json gates')

        // Approve ordinary src/a.ts with remember: true.
        await harness.resolveUiGate({ id: gateA.gateId, approved: [0], remember: true })

        // Protected .pi/mcp.json gate MUST remain parked!
        const stillPending = await harness.listPendingUiGates()
        expect(stillPending).toHaveLength(1)
        expect(stillPending[0]?.gateId).toBe(gateMcp.gateId)

        // Deny .pi/mcp.json explicitly and verify it stayed untouched while src/a.ts updated.
        await harness.resolveUiGate({ id: gateMcp.gateId, approved: [] })
        await promptPromise

        expect(fs.readFileSync(path.join(ws, 'src', 'a.ts'), 'utf8')).toBe('export const a = 9\n')
        expect(fs.readFileSync(path.join(ws, '.pi', 'mcp.json'), 'utf8')).toBe('{"servers":{}}\n')
      } finally {
        await harness.close()
      }
    } finally {
      await unified.close()
    }
  })

  it('rejects out-of-range approved hunk indices without waking sibling gates or setting skipPreApplyReview', async () => {
    const dir = makeTempDir('openpi-cm-preapply-invalid-')
    const ws = path.join(dir, 'ws')
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true })
    fs.writeFileSync(path.join(ws, 'src', 'a.ts'), 'export const a = 1\n')
    fs.writeFileSync(path.join(ws, 'src', 'b.ts'), 'export const b = 1\n')

    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)

      const script = [
        'const results = await Promise.allSettled([',
        '  tools.edit({ path: "src/a.ts", edits: [{ oldText: "const a = 1", newText: "const a = 2" }] }),',
        '  tools.edit({ path: "src/b.ts", edits: [{ oldText: "const b = 1", newText: "const b = 2" }] }),',
        ']);',
        'return JSON.stringify(results);',
      ].join('\n')

      const faux = fauxProvider()
      faux.setResponses([
        () =>
          fauxAssistantMessage([fauxToolCall('codemode', { code: script }, { id: 'cm-3' })], {
            stopReason: 'toolUse',
          }),
        () => fauxAssistantMessage([fauxText('done')]),
      ])
      const models = createModels()
      models.setProvider(faux.provider)
      const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

      const harness = await openMultiDurableHarness({
        storage: unified.storage,
        models,
        permissionStore: store,
        review: { enabled: true },
        useLocalDaemon: false,
        codemode: true,
        subagents: false,
      })
      try {
        const conv = await harness.createConversation({ cwd: ws, model: modelRef })
        const promptPromise = harness.prompt(conv.conversationId, 'invalid index batch', 'req-cm3')

        await vi.waitFor(
          async () => {
            expect(await harness.listPendingUiGates()).toHaveLength(2)
          },
          { timeout: 5_000 }
        )

        const pending = await harness.listPendingUiGates()
        const gateA = pending.find(
          (g) => g.request.method === 'preapply_review' && g.request.review.path.includes('a.ts')
        )
        const gateB = pending.find(
          (g) => g.request.method === 'preapply_review' && g.request.review.path.includes('b.ts')
        )
        if (!gateA || !gateB) throw new Error('Expected both gates')

        // Resolve Gate 1 with INVALID hunk index [999] + remember: true -> MUST NOT wake Gate 2!
        await harness.resolveUiGate({ id: gateA.gateId, approved: [999], remember: true })
        const stillPending = await harness.listPendingUiGates()
        expect(stillPending).toHaveLength(1)
        expect(stillPending[0]?.gateId).toBe(gateB.gateId)

        // Deny Gate 2 and confirm neither file changed.
        await harness.resolveUiGate({ id: gateB.gateId, approved: [] })
        await promptPromise
        expect(fs.readFileSync(path.join(ws, 'src', 'a.ts'), 'utf8')).toBe('export const a = 1\n')
        expect(fs.readFileSync(path.join(ws, 'src', 'b.ts'), 'utf8')).toBe('export const b = 1\n')
      } finally {
        await harness.close()
      }
    } finally {
      await unified.close()
    }
  })
})
