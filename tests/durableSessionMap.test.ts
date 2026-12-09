import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  type UserMessage,
} from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it } from 'vitest'
import { BASH_KIND } from '../electron/pi/durable/bash'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { BRANCH_KIND } from '../electron/pi/durable/sessionItems'
import {
  buildDurableSessionTrajectory,
  buildDurableSessionTree,
} from '../electron/pi/durable/sessionMapProjection'
import type { EntryRecord } from '../electron/pi/durable/types'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { durableSessionPath } from '../electron/session/durablePath'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { assistant, conversationId, entryId } from './helpers/wireEvents'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

const header = { sessionId: 'durable-1', cwd: '/w', startedAt: '2026-10-27T00:00:00.000Z' }

function user(id: number, text: string, ts = id * 1000): EntryRecord {
  const msg: UserMessage = { role: 'user', content: text, timestamp: ts }
  return { id: entryId(id), conversationId: conversationId(1), kind: 'pi.user', model: [msg] }
}

function reply(id: number, text: string, ts = id * 1000): EntryRecord {
  return {
    id: entryId(id),
    conversationId: conversationId(1),
    kind: 'pi.assistant',
    model: [
      {
        ...assistant(text),
        provider: 'faux',
        model: 'faux-1',
        timestamp: ts,
        usage: {
          input: 100,
          output: 40,
          cacheRead: 10,
          cacheWrite: 5,
          totalTokens: 155,
          cost: { input: 0.001, output: 0.002, cacheRead: 0, cacheWrite: 0, total: 0.003 },
        },
      },
    ],
  }
}

function toolResult(id: number): EntryRecord {
  return {
    id: entryId(id),
    conversationId: conversationId(1),
    kind: 'pi.tool_result',
    model: [
      {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'read',
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
        timestamp: id * 1000,
      },
    ],
  }
}

function bashEntry(id: number, command: string, ts = id * 1000): EntryRecord {
  return {
    id: entryId(id),
    conversationId: conversationId(1),
    kind: BASH_KIND,
    data: { command, output: 'ok', exitCode: 0, cancelled: false, truncated: false, timestamp: ts },
  }
}

describe('buildDurableSessionTree & buildDurableSessionTrajectory', () => {
  it('uses decimal EntryRecord ids, splices toolResult & branch markers, and computes trajectory metrics', () => {
    const history: EntryRecord[] = [
      user(1, 'hello', 10_000),
      reply(2, 'hi there', 12_500),
      toolResult(3),
      bashEntry(4, 'echo hi', 13_000),
      { id: entryId(5), conversationId: conversationId(1), kind: BRANCH_KIND, data: { at: null } },
      user(6, 'follow up', 15_000),
      reply(7, 'second answer', 16_200),
    ]

    const tree = buildDurableSessionTree({
      sessionPath: 'durable://1',
      header,
      histories: [history],
    })
    expect(tree.branches).toHaveLength(1)
    expect(tree.forkPoints).toEqual([])
    expect(tree.activeLeafId).toBe('7')
    expect(tree.branches[0]?.nodes.map((n) => n.id)).toEqual(['1', '2', '4', '6', '7'])
    const bashNode = tree.branches[0]?.nodes.find((n) => n.id === '4')
    expect(bashNode?.role).toBe('assistant')
    expect(bashNode?.contentPreview).toBe('$ echo hi')
    expect(tree.branches[0]?.nodes.find((n) => n.id === '6')?.parentId).toBe('4')

    const trajectory = buildDurableSessionTrajectory({
      sessionPath: 'durable://1',
      header,
      histories: [history],
    })
    expect(trajectory.activeLeafId).toBe('7')
    expect(trajectory.rows.map((r) => r.entryId)).toEqual(['1', '2', '4', '6', '7'])
    const firstReply = trajectory.rows.find((r) => r.entryId === '2')
    expect(firstReply).toMatchObject({
      role: 'assistant',
      model: 'faux-1',
      provider: 'faux',
      inputTokens: 100,
      outputTokens: 40,
      cacheReadTokens: 10,
      cacheWriteTokens: 5,
      totalTokens: 155,
      cost: 0.003,
      durationMs: 2500,
    })
    const secondReply = trajectory.rows.find((r) => r.entryId === '7')
    expect(secondReply?.durationMs).toBe(1200)
  })
})

describe('durable session map multi-branch persistence across restarts', () => {
  it('hydrates sibling branches across restart, hides old branch heads, and isolates forks', async () => {
    const dir = fs.realpathSync(makeTempDir('openpi-durable-map-'))
    const workspace = fs.realpathSync(makeTempDir('openpi-ws-'))
    const dbPath = path.join(dir, 'openpi.sqlite')
    const faux = fauxProvider()
    faux.setResponses([
      fauxAssistantMessage('answer one'),
      fauxAssistantMessage('answer two'),
      fauxAssistantMessage('branch answer'),
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const model = { provider: faux.provider.id, modelId: faux.models[0].id }

    const unified1 = await openUnifiedDatabase(dbPath)
    const index1 = await SessionIndexStore.open(unified1.db)
    const harness1 = await openMultiDurableHarness({
      storage: unified1.storage,
      models,
      tools: false,
      policy: false,
      useLocalDaemon: false,
    })

    const upsertRow = (index: SessionIndexStore, convId: number, root: number, title: string) =>
      index.upsertDurableSession({
        path: durableSessionPath(convId),
        sessionId: `durable-${convId}`,
        cwd: workspace,
        title,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        durableConversationId: convId,
        rootConversationId: root,
      })

    const created = await harness1.createConversation({ cwd: workspace, model })
    const rootId = created.conversationId
    await upsertRow(index1, rootId, rootId, 'Root session')

    const h = (id: number) => ({
      sessionId: `durable-${id}`,
      cwd: workspace,
      startedAt: new Date().toISOString(),
    })
    await harness1.prompt(rootId, 'turn 1')
    await harness1.prompt(rootId, 'turn 2')
    const initialTree = await harness1.getSessionTree(rootId, durableSessionPath(rootId), h(rootId))
    const firstAssistant = initialTree.branches[0]?.nodes.find((n) => n.role === 'assistant')
    if (!firstAssistant) throw new Error('expected firstAssistant node')

    const nav = await harness1.navigate(rootId, firstAssistant.id, h(rootId))
    expect(nav.result.switched).toBe(true)
    expect(nav.result.leafEntryId).toBe(firstAssistant.id)
    const branchId = nav.activeConversationId
    expect(branchId).not.toBe(rootId)

    await harness1.prompt(branchId, 'branch turn')
    await upsertRow(index1, branchId, rootId, 'Root session')
    await index1.setDurableBranchHead(rootId, branchId)

    // Sidebar lists only the active branch head, while old branch stays authorized.
    const listedBeforeFork = await index1.listSessions({}, null, workspace)
    expect(listedBeforeFork.map((s) => s.path)).toEqual([durableSessionPath(branchId)])
    expect(index1.isAuthorizedDurableSession(durableSessionPath(rootId))).toBe(true)

    const forkedId = await harness1.fork(branchId, firstAssistant.id, h(branchId))
    await upsertRow(index1, forkedId, forkedId, 'Forked session')
    const listedAfterFork = await index1.listSessions({}, null, workspace)
    expect(listedAfterFork.map((s) => s.path).sort()).toEqual(
      [durableSessionPath(branchId), durableSessionPath(forkedId)].sort()
    )

    // Close everything and reopen from disk to verify cross-restart branch hydration.
    await harness1.close()
    await unified1.close()

    const unified2 = await openUnifiedDatabase(dbPath)
    const index2 = await SessionIndexStore.open(unified2.db)
    const harness2 = await openMultiDurableHarness({
      storage: unified2.storage,
      models,
      tools: false,
      policy: false,
      useLocalDaemon: false,
    })

    const siblingIds = await index2.listDurableBranchIds(rootId)
    expect(siblingIds).toEqual([rootId, branchId])
    await harness2.openConversation({
      conversationId: branchId,
      cwd: workspace,
      branchConversationIds: siblingIds,
    })
    const reopenedTree = await harness2.getSessionTree(
      branchId,
      durableSessionPath(branchId),
      h(branchId)
    )
    expect(reopenedTree.branches).toHaveLength(2)
    expect(reopenedTree.forkPoints).toHaveLength(1)
    expect(reopenedTree.forkPoints[0]?.entryId).toBe(firstAssistant.id)
    expect(reopenedTree.activeLeafId).not.toBeNull()

    // Late upsert on an abandoned branch must NOT flip is_branch_head back to 1.
    await upsertRow(index2, rootId, rootId, 'Late sync on old branch')
    const listedAfterLateSync = await index2.listSessions({}, null, workspace)
    expect(listedAfterLateSync.map((s) => s.path)).not.toContain(durableSessionPath(rootId))

    // Navigating to the very first user message creates a new root branch with leafEntryId === null.
    const firstUser = reopenedTree.branches[0]?.nodes.find((n) => n.role === 'user')
    if (!firstUser) throw new Error('expected firstUser node')
    const rootNav = await harness2.navigate(branchId, firstUser.id, h(branchId))
    expect(rootNav.result.switched).toBe(true)
    expect(rootNav.result.leafEntryId).toBeNull()
    expect(rootNav.result.editorText).toBe('turn 1')

    const emptyId = rootNav.activeConversationId
    const emptyTree = await harness2.getSessionTree(
      emptyId,
      durableSessionPath(emptyId),
      h(emptyId)
    )
    const emptyTraj = await harness2.getSessionTrajectory(
      emptyId,
      durableSessionPath(emptyId),
      h(emptyId)
    )
    expect(emptyTree.activeLeafId).toBeNull()
    expect(emptyTraj.activeLeafId).toBeNull()
    expect(emptyTraj.rows).toEqual([])

    // Deleting the navigated branch head must include rootId + branchId and spare independent fork.
    const targets = await index2.listDurableDeletionTargets([durableSessionPath(branchId)])
    expect(targets.sort((a, b) => a - b)).toEqual([rootId, branchId].sort((a, b) => a - b))
    await index2.markDurableSessionsDeleted(
      [durableSessionPath(branchId)],
      new Date().toISOString()
    )
    expect(index2.isAuthorizedDurableSession(durableSessionPath(rootId))).toBe(false)
    expect(index2.isAuthorizedDurableSession(durableSessionPath(branchId))).toBe(false)
    expect(index2.isAuthorizedDurableSession(durableSessionPath(forkedId))).toBe(true)

    await harness2.close()
    await unified2.close()
  })
})
