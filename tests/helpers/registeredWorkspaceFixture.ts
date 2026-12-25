import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { vi } from 'vitest'
import { ConversationAttachmentStore } from '../../daemon/attachmentStore'
import { buildDaemonRpc } from '../../daemon/remoteWiring'
import { buildArtifactRpcMethods } from '../../daemon/rpc/artifactMethods'
import { buildAttachmentRpcMethods } from '../../daemon/rpc/attachmentMethods'
import { isRegisteredDaemonConversation } from '../../daemon/rpc/registeredConversation'
import { buildSearchRpcMethods } from '../../daemon/rpc/searchMethods'
import { createDaemonSideQuestionController } from '../../daemon/rpc/sideQuestionMethods'
import { createDaemonUiEventController } from '../../daemon/runtimeUiEvents'
import { RemoteAuth } from '../../server/remote/auth'
import { RemoteDeviceStore } from '../../server/remote/devices'
import { GateRegistry } from '../../server/remote/gates'
import { createArtifactStore } from '../../server/services/artifactStore'
import { openPermissionStore } from '../../server/services/permissionStore'
import type { DurableMainHost } from '../../server/session/durableMainTypes'
import { createNotificationStore } from '../../server/session/notificationStore'
import { createRemoteTargetStore } from '../../server/session/remoteTargetStore'
import { SessionIndexStore } from '../../server/session/sessionIndex'
import { createSessionSearchIndex } from '../../server/session/sessionSearchIndex'
import { upsertSessionWorktree } from '../../server/session/worktreeStore'

export function makeFakeResponse() {
  let status = 0
  let body = ''
  return {
    destroyed: false,
    writableEnded: false,
    headersSent: false,
    writeHead(s: number) {
      status = s
      this.headersSent = true
    },
    end(chunk?: string | Buffer) {
      if (chunk) body += chunk.toString()
      this.writableEnded = true
    },
    status: () => status,
    body: () => body,
  }
}

export async function createRegisteredWorkspaceFixture(
  cleanupFns: Array<() => Promise<void> | void>
) {
  const mkTmp = (prefix: string): string => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
    cleanupFns.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    return dir
  }
  const dataDir = mkTmp('coca-rw-data-')
  const agentDir = mkTmp('coca-rw-agent-')
  const regDir = mkTmp('coca-rw-reg-')
  const unregDir = mkTmp('coca-rw-unreg-')
  const wtDir = mkTmp('coca-rw-wt-')
  const db = await openNodeSqliteDatabase(':memory:')
  await db.exec('PRAGMA foreign_keys = ON')
  const sessionIndex = await SessionIndexStore.open(db)
  cleanupFns.push(() => db.close())

  await sessionIndex.upsertWorkspace(regDir)
  const remoteTargets = createRemoteTargetStore(db, path.join(dataDir, 'known_hosts'))
  const target = await remoteTargets.saveTarget({ label: 'box', host: 'box.example' })
  const sshKey = await remoteTargets.upsertRemoteWorkspace(target.id, '/srv/app')
  const now = new Date().toISOString()
  const seed = (
    id: number,
    cwd: string,
    wsPath: string,
    extra?: { rootId?: number; ownerTaskId?: number }
  ) =>
    sessionIndex.upsertDurableSession({
      path: `durable://${id}`,
      sessionId: `durable-${id}`,
      durableConversationId: id,
      rootConversationId: extra?.rootId ?? id,
      ownerTaskId: extra?.ownerTaskId ?? null,
      isBranchHead: true,
      cwd,
      workspacePath: wsPath,
      title: `S${id}`,
      createdAt: now,
      updatedAt: now,
    })

  await seed(1, regDir, regDir)
  await seed(2, unregDir, unregDir)
  await seed(3, unregDir, unregDir)
  await sessionIndex.markDurableSessionsArchived(['durable://3'], now)
  await seed(4, regDir, regDir)
  await sessionIndex.markDurableSessionsArchived(['durable://4'], now)
  await seed(5, unregDir, unregDir, { rootId: 2, ownerTaskId: 77 })
  await seed(6, wtDir, regDir)
  await upsertSessionWorktree(db, {
    sessionPath: 'durable://6',
    rootCwd: regDir,
    worktreePath: wtDir,
    branchName: 'coca/wt6',
    createdAt: Date.now(),
  })
  await seed(7, sshKey, sshKey)
  await db.run(
    `insert into session_search_fts(conversation_id, entry_id, workspace_path, role, title, content)
     values (1, 1, ?, 'user', 'S1', 'needle_tok'), (2, 2, ?, 'user', 'S2', 'needle_tok')`,
    regDir,
    unregDir
  )
  const artifactStore = createArtifactStore(db)
  const unregArtifact = await artifactStore.publish({
    conversationId: 2,
    title: 'Hidden',
    html: '<p>x</p>',
  })
  const searchIndex = createSessionSearchIndex(db)
  const hostCalls: string[] = []
  const ok = (tag: string) => async () => {
    hostCalls.push(tag)
    return { ok: true }
  }
  const host = {
    egressProxy: { isEnabled: () => false },
    isConversationAuthorized: async () => true,
    authorizeSubagentConversation: async (id: number) =>
      id === 5 ? { rootConversationId: 2, ownerTaskId: 77, cwd: unregDir } : null,
    openConversationMeta: async (id: number) => {
      hostCalls.push(`open:${id}`)
      return {
        cwd: regDir,
        sessionFile: `durable://${id}`,
        runtime: 'durable',
        sessionId: `durable-${id}`,
        sessionName: `S${id}`,
        model: null,
        thinkingLevel: 'medium',
      }
    },
    getSessionHistoryPage: async () => (hostCalls.push('history'), { messages: [] }),
    loadOlderEntries: async () => (hostCalls.push('loadOlder'), { entries: [], hasMore: false }),
    getSessionTree: async () => (hostCalls.push('tree'), { branches: [] }),
    getSessionTrajectory: async () => (hostCalls.push('trajectory'), { nodes: [] }),
    getConversationStats: async () => (hostCalls.push('stats'), {}),
    renameConversation: ok('rename'),
    submitConversationInput: ok('submit'),
    abortConversation: async () => void hostCalls.push('abort'),
    abortSubmission: async () => (hostCalls.push('abortSub'), { status: 'not_found' }),
    setBackgroundConversationModel: ok('setModel'),
    setConversationThinking: ok('setThinking'),
    setConversationOrchestrator: ok('setOrch'),
    compactConversation: ok('compact'),
    forkConversation: ok('fork'),
    navigateConversationTree: ok('nav'),
    stopSubagent: ok('stopSub'),
    sendSubagentMessage: ok('sendSub'),
    getConversationPermissionById: ok('getPerm'),
    setConversationPermissionModeById: ok('setPerm'),
    // SAFETY: test double supplies only the host methods invoked by exercised RPCs.
  } as unknown as DurableMainHost

  const isActiveReg = (id: number) =>
    isRegisteredDaemonConversation(sessionIndex, host, id).then(
      (allowed) => allowed && !sessionIndex.isDurableSessionArchivedOrDeleted(`durable://${id}`)
    )
  const hub = { hasGlobalDeviceClient: () => true, sendToDevice: vi.fn() }
  const sideQuestion = createDaemonSideQuestionController({
    dataDir,
    agentDir,
    sessionIndex,
    host,
    hub,
    getDb: () => db,
  })
  const auth = new RemoteAuth(await RemoteDeviceStore.open(db))
  const ownerPair = await auth.pair(auth.beginPairing().code, 'Owner', '127.0.0.1')
  if (!ownerPair.ok) throw new Error('fixture pair failed')
  const rpc = buildDaemonRpc({
    agentDir,
    dataDir,
    version: '0.13.0',
    cipherSource: 'key_file',
    sessionIndex,
    permissionStore: await openPermissionStore(db, sessionIndex),
    notificationStore: createNotificationStore(db),
    host,
    uiEvents: createDaemonUiEventController(new GateRegistry()),
    isControlEnabled: () => true,
    onSessionIndexChanged: () => undefined,
    onNotificationsChanged: async () => undefined,
    onPermissionsChanged: () => undefined,
    db,
    auth,
    extraRpcMethods: [
      ...buildSearchRpcMethods({ searchIndex, isAuthorizedConversation: isActiveReg }),
      ...buildAttachmentRpcMethods({
        attachmentStore: new ConversationAttachmentStore({ dataDir }),
        isAuthorizedConversation: isActiveReg,
      }),
      ...buildArtifactRpcMethods({ artifactStore, isAuthorizedConversation: isActiveReg }),
      ...sideQuestion.methods,
    ],
    log: () => undefined,
  })
  return {
    agentDir,
    unregDir,
    db,
    auth,
    deviceToken: ownerPair.deviceToken,
    sessionIndex,
    searchIndex,
    unregArtifact,
    host,
    hostCalls,
    isActiveReg,
    call: (method: string, params: Record<string, unknown> = {}) =>
      rpc.dispatch(method, params, { deviceId: ownerPair.device.id, role: 'owner' }),
  }
}
