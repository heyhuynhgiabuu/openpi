import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { planUnifiedPolicy } from '../electron/pi/durable/policyEvaluation'
import { isRememberScopeAllowed } from '../electron/pi/durable/uiGateRecords'
import { openPermissionStore } from '../electron/services/permissionStore'
import { checkProtectedPath, clearHardProtectedRoots } from '../electron/services/protectedPaths'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { createPendingPermissionController } from '../electron/session/pendingPermissionModes'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearHardProtectedRoots()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('durablePermissionModes — security & lifecycle edge cases', () => {
  it('blocks remote symlink escaping into a Deny-ruled directory (P0-1)', async () => {
    const dir = makeTempDir('openpi-perm-remote-sym-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)
      await store.addRule({
        scope: 'remote',
        category: 'file_read',
        action: 'deny',
        pattern: '/srv/secrets',
      })

      const decision = await planUnifiedPolicy(
        { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: '/srv/app/link.txt' } },
        {
          workspacePath: '/srv/app',
          isRemote: true,
          canonicalRemotePath: '/srv/secrets/prod.env',
          mode: 'yolo',
          permissionStore: store,
        }
      )
      expect(decision.kind).toBe('block')
    } finally {
      await unified.close()
    }
  })

  it('hard-blocks /etc/passwd, /etc/sudoers, and /private/etc/shadow even in YOLO (P0-4)', async () => {
    const dir = makeTempDir('openpi-perm-sysauth-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)
      for (const target of ['/etc/passwd', '/etc/sudoers', '/private/etc/shadow']) {
        expect(checkProtectedPath(target, dir)).toMatchObject({
          level: 'hard',
          rule: 'system-auth-files',
        })
        const res = await planUnifiedPolicy(
          { type: 'toolCall', id: 'c', name: 'read', arguments: { path: target } },
          { workspacePath: dir, mode: 'yolo', permissionStore: store }
        )
        expect(res.kind).toBe('block')
      }
    } finally {
      await unified.close()
    }
  })

  it('rejects forged rememberScope when gate did not offer it (P0-3)', () => {
    const summaryWithoutAlways = {
      gateId: 'gate:1:k1',
      taskId: 1,
      conversationId: 1,
      signalKey: 'k1',
      createdAt: Date.now(),
      request: {
        id: 'gate:1:k1',
        method: 'confirm' as const,
        title: 'Run bash?',
        message: 'echo hi',
      },
    }
    expect(isRememberScopeAllowed(summaryWithoutAlways, 'always')).toBe(false)
    expect(isRememberScopeAllowed(summaryWithoutAlways, 'conversation')).toBe(false)

    const summaryWithConvOnly = {
      ...summaryWithoutAlways,
      request: {
        ...summaryWithoutAlways.request,
        rememberOptions: [{ scope: 'conversation' as const, label: 'Allow for conversation' }],
      },
    }
    expect(isRememberScopeAllowed(summaryWithConvOnly, 'conversation')).toBe(true)
    expect(isRememberScopeAllowed(summaryWithConvOnly, 'always')).toBe(false)
  })

  it('falls back to confirm gate in Strict mode when options.review is absent (P1-8)', async () => {
    const dir = makeTempDir('openpi-perm-strict-fallback-')
    const target = path.join(dir, 'notes.txt')
    const decision = await planUnifiedPolicy(
      {
        type: 'toolCall',
        id: 'c1',
        name: 'write',
        arguments: { path: target, content: 'hello' },
      },
      { workspacePath: dir, mode: 'strict' }
    )
    expect(decision.kind).toBe('gate')
    if (decision.kind === 'gate') {
      expect(decision.request.method).toBe('confirm')
    }
  })

  it('persists pre-first-prompt mode per workspace and consumes it on conversation create (P1-9)', async () => {
    const dir = makeTempDir('openpi-perm-pending-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)
      const ctrl = createPendingPermissionController({
        getActive: () => null,
        getHarness: () => Promise.reject(new Error('not needed')),
        permissionStore: store,
      })

      const set = await ctrl.setActiveMode('strict', dir)
      expect(set).toMatchObject({ effectiveMode: 'strict', overrideMode: 'strict' })

      const got = await ctrl.getActive(dir)
      expect(got).toMatchObject({ effectiveMode: 'strict', overrideMode: 'strict' })

      expect(ctrl.consumePendingMode(dir)).toBe('strict')
      expect(ctrl.consumePendingMode(dir)).toBeNull()
    } finally {
      await unified.close()
    }
  })

  it('keeps explicit ask rules enforced over conversation grants and omits rememberOptions (R2 P1-1)', async () => {
    const dir = makeTempDir('openpi-perm-ask-override-')
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const index = await SessionIndexStore.open(unified.db)
      const store = await openPermissionStore(unified.db, index)
      await store.addRule({
        scope: 'local',
        category: 'mcp_tool',
        action: 'ask',
        pattern: 'mcp__github__create_issue',
      })
      await store.addRule({
        scope: 'local',
        category: 'browser_url',
        action: 'ask',
        pattern: 'https://example.com',
      })

      const policyDoc = {
        allowedMcpTools: ['mcp__github__create_issue'],
        allowedOrigins: ['https://example.com'],
      }
      const mcpDecision = await planUnifiedPolicy(
        { type: 'toolCall', id: 'm1', name: 'mcp__github__create_issue', arguments: {} },
        { workspacePath: dir, mode: 'yolo', permissionStore: store, policyDoc }
      )
      expect(mcpDecision.kind).toBe('gate')
      if (mcpDecision.kind === 'gate' && mcpDecision.request.method === 'confirm') {
        expect(mcpDecision.request.rememberOptions).toBeUndefined()
      }

      const navDecision = await planUnifiedPolicy(
        {
          type: 'toolCall',
          id: 'n1',
          name: 'browser_navigate_page',
          arguments: { url: 'https://example.com/docs' },
        },
        {
          workspacePath: dir,
          mode: 'yolo',
          permissionStore: store,
          policyDoc,
          gateBrowserNavigation: true,
        }
      )
      expect(navDecision.kind).toBe('gate')
      if (navDecision.kind === 'gate' && navDecision.request.method === 'confirm') {
        expect(navDecision.request.rememberOptions).toBeUndefined()
      }
    } finally {
      await unified.close()
    }
  })
})
