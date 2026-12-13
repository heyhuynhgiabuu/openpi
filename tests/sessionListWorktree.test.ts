import os from 'node:os'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it } from 'vitest'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { upsertSessionWorktree } from '../electron/session/worktreeStore'

describe('session list worktree branch', () => {
  it('reports the worktree branch from session_worktrees and null otherwise', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    try {
      const index = await SessionIndexStore.open(db)
      const root = os.tmpdir()
      const base = {
        cwd: root,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: new Date().toISOString(),
      }
      await index.upsertDurableSession({
        ...base,
        path: 'durable://1',
        sessionId: 's1',
        title: 'plain',
        durableConversationId: 1,
      })
      await index.upsertDurableSession({
        ...base,
        path: 'durable://2',
        sessionId: 's2',
        title: 'isolated',
        durableConversationId: 2,
      })
      await upsertSessionWorktree(db, {
        sessionPath: 'durable://2',
        rootCwd: root,
        worktreePath: `${root}/wt`,
        branchName: 'openpi/a1b2c3d4',
        createdAt: Date.now(),
      })

      const byPath = new Map((await index.listSessions()).map((item) => [item.path, item]))
      expect(byPath.get('durable://1')?.worktreeBranch).toBeNull()
      expect(byPath.get('durable://2')?.worktreeBranch).toBe('openpi/a1b2c3d4')
    } finally {
      await db.close()
    }
  })
})
