import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { Harness, MemoryStorage, createRegistry } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { forkAtLeaf } from '../electron/pi/durable/branches'
import { BRANCH_KIND } from '../electron/pi/durable/sessionItems'
import { SESSION_NAME_KIND } from '../electron/pi/durable/stats'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { durableSessionPath } from '../electron/session/durablePath'
import {
  markDurableSessionsArchived,
  markDurableSessionsDeleted,
  resolveParentSessionInfo,
  setDurableBranchHead,
} from '../electron/session/durableSessionQueries'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { forkSessionSchema } from '../src/lib/ipc'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const harness = await Harness.open(
    new MemoryStorage(),
    { models, registry: createRegistry() },
    BACKGROUND_CONTEXT
  )
  try {
    await run(harness)
  } finally {
    await harness.close(BACKGROUND_CONTEXT)
  }
}

describe('Slice 4: Forking v2 backend', () => {
  it('forkSessionSchema accepts empty/undefined/entryId and rejects empty string', () => {
    expect(forkSessionSchema.parse(undefined)).toEqual({})
    expect(forkSessionSchema.parse({})).toEqual({})
    expect(forkSessionSchema.parse({ entryId: 'abc' })).toEqual({ entryId: 'abc' })
    expect(() => forkSessionSchema.parse({ entryId: '' })).toThrow()
  })

  it('forkAtLeaf rejects empty, name-only, and branch-marker-only conversations', async () => {
    await withHarness(async (harness) => {
      const empty = await harness.createConversation(
        { ownership: { kind: 'ownerless' } },
        BACKGROUND_CONTEXT
      )
      await expect(forkAtLeaf([empty], BACKGROUND_CONTEXT)).rejects.toThrow(
        'Cannot fork an empty session'
      )

      const nameOnly = await harness.createConversation(
        { ownership: { kind: 'ownerless' } },
        BACKGROUND_CONTEXT
      )
      const nameSub = await nameOnly.submit(
        { type: 'write', entry: { kind: SESSION_NAME_KIND, data: { name: 'Named' } } },
        BACKGROUND_CONTEXT
      )
      await nameSub.wait(BACKGROUND_CONTEXT)
      await expect(forkAtLeaf([nameOnly], BACKGROUND_CONTEXT)).rejects.toThrow(
        'Cannot fork an empty session'
      )

      const branchOnly = await harness.createConversation(
        { ownership: { kind: 'ownerless' } },
        BACKGROUND_CONTEXT
      )
      const markerSub = await branchOnly.submit(
        { type: 'write', entry: { kind: BRANCH_KIND, data: { at: null } } },
        BACKGROUND_CONTEXT
      )
      await markerSub.wait(BACKGROUND_CONTEXT)
      await expect(forkAtLeaf([branchOnly], BACKGROUND_CONTEXT)).rejects.toThrow(
        'Cannot fork an empty session'
      )
    })
  })

  it('forkAtLeaf forks at the last non-branch-marker entry', async () => {
    await withHarness(async (harness) => {
      const conv = await harness.createConversation(
        { ownership: { kind: 'ownerless' } },
        BACKGROUND_CONTEXT
      )
      const msgSub = await conv.submit(
        { type: 'write', entry: { kind: 'pi.user', model: [] } },
        BACKGROUND_CONTEXT
      )
      await msgSub.wait(BACKGROUND_CONTEXT)
      const markerSub = await conv.submit(
        { type: 'write', entry: { kind: BRANCH_KIND, data: { at: '1' } } },
        BACKGROUND_CONTEXT
      )
      await markerSub.wait(BACKGROUND_CONTEXT)

      const forked = await forkAtLeaf([conv], BACKGROUND_CONTEXT)
      const page = await forked.entries({ order: 'ascending' }, 50, undefined, BACKGROUND_CONTEXT)
      expect(page.items.some((e) => e.kind === 'pi.user')).toBe(true)
      expect(page.items.some((e) => e.kind === BRANCH_KIND)).toBe(false)
    })
  })

  it('persists parent_session_path across upserts, branch head shifts, archive, and delete', async () => {
    const dir = makeTempDir('openpi-fork-db-')
    const db = await openUnifiedDatabase(path.join(dir, 'openpi.sqlite'))
    try {
      const store = await SessionIndexStore.open(db.db)
      const parentPath = durableSessionPath(1)
      const parentBranchPath = durableSessionPath(2)
      const forkPath = durableSessionPath(3)
      const now = new Date().toISOString()

      await store.upsertDurableSession({
        path: parentPath,
        sessionId: 'durable-1',
        cwd: dir,
        title: 'Parent Original',
        createdAt: now,
        updatedAt: now,
        durableConversationId: 1,
        rootConversationId: 1,
      })
      await store.upsertDurableSession({
        path: forkPath,
        sessionId: 'durable-3',
        cwd: dir,
        title: 'Forked Child',
        createdAt: now,
        updatedAt: now,
        durableConversationId: 3,
        rootConversationId: 3,
        parentSessionPath: parentPath,
      })
      await store.upsertDurableSession({
        path: forkPath,
        sessionId: 'durable-3',
        cwd: dir,
        title: 'Forked Child Updated',
        createdAt: now,
        updatedAt: now,
        durableConversationId: 3,
        rootConversationId: 3,
        parentSessionPath: null,
      })

      const direct = await resolveParentSessionInfo(db.db, forkPath)
      expect(direct).toEqual({
        parentSessionPath: parentPath,
        parentSessionTitle: 'Parent Original',
        parentSessionAvailable: true,
        parentSessionArchived: false,
      })

      await store.upsertDurableSession({
        path: parentBranchPath,
        sessionId: 'durable-2',
        cwd: dir,
        title: 'Parent Head',
        createdAt: now,
        updatedAt: now,
        durableConversationId: 2,
        rootConversationId: 1,
      })
      await setDurableBranchHead(db.db, 1, 2)
      const shifted = await resolveParentSessionInfo(db.db, forkPath)
      expect(shifted).toEqual({
        parentSessionPath: parentBranchPath,
        parentSessionTitle: 'Parent Head',
        parentSessionAvailable: true,
        parentSessionArchived: false,
      })

      await markDurableSessionsArchived(db.db, [parentBranchPath], now)
      const archived = await resolveParentSessionInfo(db.db, forkPath)
      expect(archived?.parentSessionAvailable).toBe(false)
      expect(archived?.parentSessionArchived).toBe(true)

      await markDurableSessionsDeleted(db.db, [parentBranchPath], now)
      const deleted = await resolveParentSessionInfo(db.db, forkPath)
      expect(deleted?.parentSessionAvailable).toBe(false)
      expect(deleted?.parentSessionArchived).toBe(false)
    } finally {
      await db.close()
    }
  })
})
