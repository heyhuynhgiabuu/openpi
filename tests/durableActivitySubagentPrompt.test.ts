import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MultiDurableHarness } from '../electron/pi/durable/multiHarnessTypes'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableActivity } from '../electron/session/durableActivity'
import { durableSessionPath } from '../electron/session/durablePath'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('durableActivity — subagent prompt roll-up without sessions row (Invariant #4)', () => {
  it('attributes parked subagent gate to root conversation via resolveSubagentOwnership', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-subagent-activity-'))
    tempDirs.push(dir)
    const unified = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const sessionIndex = await SessionIndexStore.open(unified.db)
      // Root conversation 1 exists in `sessions`; subagent child 99 does NOT (Invariant #4).
      await sessionIndex.upsertDurableSession({
        path: durableSessionPath(1),
        sessionId: 'durable-1',
        cwd: dir,
        workspacePath: dir,
        title: 'Root session',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        durableConversationId: 1,
        rootConversationId: 1,
        lastModel: 'claude',
        messageCount: 1,
        firstMessage: 'hello',
      })
      expect(sessionIndex.getDurableRootConversationId(durableSessionPath(99))).toBeNull()

      const harness = {
        listOpenConversationIds: () => [1],
        subscribeEvents: vi.fn(async () => async () => undefined),
        resolveSubagentOwnership: vi.fn(async (id: number) =>
          id === 99 ? { rootConversationId: 1, ownerTaskId: 42 } : null
        ),
      } as unknown as MultiDurableHarness

      const updates: Array<{ conversationId: number; status: string }> = []
      const activity = createDurableActivity({
        getHarness: async () => harness,
        sessionIndex,
        onUpdate: (entry) =>
          updates.push({ conversationId: entry.conversationId, status: entry.status }),
      })

      activity.onPrompt(99, 'start', 'Allow MCP tool mcp__github__create_issue?')
      await vi.waitFor(() => {
        expect(updates.some((u) => u.conversationId === 1 && u.status === 'needs_input')).toBe(true)
      })
      expect(harness.resolveSubagentOwnership).toHaveBeenCalledWith(99)

      activity.onPrompt(99, 'end', 'Allow MCP tool mcp__github__create_issue?')
      await vi.waitFor(() => {
        expect(activity.snapshot().find((e) => e.conversationId === 1)?.status).toBe('running')
      })

      await activity.close()
    } finally {
      await unified.close()
    }
  })
})
