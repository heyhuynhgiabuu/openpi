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
import { planUnifiedPolicy } from '../electron/pi/durable/policyEvaluation'
import { createBrowserAgentBridge } from '../electron/services/browser/browserAgentBridge'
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

describe('durablePermissionModes — PR #356 Greptile hardening regressions', () => {
  it('blocks loopback guest click/redirect when browser_url ask rule exists unless allowOnceNav is active', () => {
    const bridge = createBrowserAgentBridge({ getController: () => null, emit: vi.fn() })
    bridge.setOriginPolicy?.({
      isDenied: () => false,
      isAllowed: () => false,
      requiresAsk: (_id, origin) => origin === 'http://localhost:3000',
    })
    expect(bridge.acquireControl(1)).toEqual({ type: 'ok' })
    expect(bridge.agentNavigationCheck('http://localhost:3000/dashboard').type).toBe('block')
    bridge.allowOnceNav(1, 'http://localhost:3000')
    expect(bridge.agentNavigationCheck('http://localhost:3000/dashboard')).toEqual({
      type: 'allow',
    })
    bridge.finishNav(1)
    expect(bridge.agentNavigationCheck('http://localhost:3000/other').type).toBe('block')
  })

  it('does not allow remote symlink escaping an allow-ruled dir', async () => {
    const dir = makeTempDir('openpi-perm-remote-allow-sym-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)
      await store.addRule({
        scope: 'remote',
        category: 'file_write',
        action: 'allow',
        pattern: '/srv/app',
      })
      const decision = await planUnifiedPolicy(
        {
          type: 'toolCall',
          id: 'r1',
          name: 'write',
          arguments: { path: '/srv/app/link.txt', content: 'x' },
        },
        {
          workspacePath: '/srv/app',
          isRemote: true,
          canonicalRemotePath: '/etc/cron.d/pwn',
          mode: 'strict',
          permissionStore: store,
        }
      )
      expect(decision.kind).toBe('gate')
    } finally {
      await unified.close()
    }
  })

  it('still filters rejected hunks on preapply_review wakeup even when remember: true skips rest of turn', async () => {
    const dir = makeTempDir('openpi-perm-partial-remember-')
    const file = path.join(dir, 'sample.txt')
    fs.writeFileSync(file, 'alpha\nmiddle\nomega\n')
    const secondFile = path.join(dir, 'second.txt')
    fs.writeFileSync(secondFile, 'orig\n')

    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)
      const faux = fauxProvider()
      faux.setResponses([
        fauxAssistantMessage(
          [
            fauxToolCall(
              'edit',
              {
                path: file,
                edits: [
                  { oldText: 'alpha', newText: 'ALPHA' },
                  { oldText: 'omega', newText: 'OMEGA' },
                ],
              },
              { id: 'e-1' }
            ),
          ],
          { stopReason: 'toolUse' }
        ),
        fauxAssistantMessage(
          [fauxToolCall('write', { path: secondFile, content: 'updated\n' }, { id: 'w-2' })],
          { stopReason: 'toolUse' }
        ),
        fauxAssistantMessage([fauxText('done')]),
      ])
      const models = createModels()
      models.setProvider(faux.provider)
      const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

      const harness = await openMultiDurableHarness({
        storage: unified.storage,
        models,
        permissionStore: store,
        useLocalDaemon: false,
        codemode: false,
        subagents: false,
        review: { enabled: true, isEnabled: () => true },
      })
      const conv = await harness.createConversation({ cwd: dir, model: modelRef })
      const runPromise = harness.prompt(conv.conversationId, 'edit files', 'req-hunk-skip')

      await vi.waitFor(
        async () => {
          const pending = await harness.listPendingUiGates()
          expect(pending).toHaveLength(1)
        },
        { timeout: 5_000 }
      )
      const [gate] = await harness.listPendingUiGates()
      if (!gate) throw new Error('Expected preapply_review gate')
      expect(gate.request.method).toBe('preapply_review')
      // Approve ONLY hunk 0 AND check "Skip review for rest of turn" (`remember: true`).
      await harness.resolveUiGate({ id: gate.gateId, approved: [0], remember: true })

      const settled = await runPromise
      expect(settled.status).toBe('done')
      const content = fs.readFileSync(file, 'utf8')
      expect(content).toBe('ALPHA\nmiddle\nomega\n')
      expect(fs.readFileSync(secondFile, 'utf8')).toBe('updated\n')
      await harness.close()
    } finally {
      await unified.close()
    }
  })
})
