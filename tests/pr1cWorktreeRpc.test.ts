import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveAuthorizedCwd } from '../daemon/rpc/authorizedCwd'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildSessionRpcMethods } from '../daemon/rpc/sessionMethods'
import type { DaemonUiEventController } from '../daemon/runtimeUiEvents'
import { isWorktree } from '../server/git/worktree'
import type { MultiDurableHarness } from '../server/pi/durable/multiHarnessTypes'
import type { OpenPiModelsRuntime } from '../server/services/credentials/modelsRuntime'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import {
  createBackgroundConversation,
  type BackgroundOpsDeps,
} from '../server/session/durableBackgroundOps'
import { createStatelessConversationOps } from '../server/session/durableConversationOps'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { getSessionWorktree } from '../server/session/worktreeStore'

const tempDirs: string[] = []
const openDbs: UnifiedDatabase[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(repoDir: string): void {
  fs.mkdirSync(repoDir, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir })
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# hello\n')
  execFileSync('git', ['add', 'README.md'], { cwd: repoDir })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })
}

function makeFakeHarness() {
  let seq = 0
  const convs = new Map<number, { cwd: string }>()
  return {
    createConversation: async (opts: { cwd: string }) => {
      seq += 1
      convs.set(seq, { cwd: opts.cwd })
      return { conversationId: seq }
    },
    openConversation: async (opts: { conversationId: number; cwd: string }) => {
      convs.set(opts.conversationId, { cwd: opts.cwd })
    },
    listOpenConversationIds: () => [...convs.keys()],
    listEntries: async () => [],
    stats: async () => ({ messageCount: 0, firstUserText: null, sessionName: null, tokenCount: 0 }),
    agentState: async () => ({
      model: { provider: 'faux', modelId: 'faux-base' },
      thinkingLevel: 'off',
      isStreaming: false,
      queueCount: 0,
      pendingToolCalls: 0,
      tools: [],
      systemPrompt: '',
    }),
    listSlashCommands: async () => [],
    readBranch: async () => ({ entries: [], leafId: null }),
    getQueued: async () => [],
    getPendingUi: async () => [],
    getActiveTasks: async () => [],
    getPermissions: async () => [],
    getCompaction: async () => null,
    readExtensionUi: async () => [],
    readTodos: async () => [],
    getOrchestrator: async () => null,
  }
}

function makeFauxRuntime() {
  const faux = fauxProvider({ models: [{ id: 'faux-base', reasoning: false }] })
  const models = createModels()
  models.setProvider(faux.provider)
  const primary = faux.getModel('faux-base')
  if (!primary) throw new Error('missing faux model')
  return {
    models,
    chooseModel: async () => ({ provider: primary.provider, modelId: primary.id, model: primary }),
    getProviders: async () => [],
    setApiKey: async () => undefined,
    removeApiKey: async () => undefined,
    reload: async () => undefined,
    diagnostics: () => [],
  }
}

async function setupEnv(opts?: {
  controlEnabled?: boolean
  worktreeStoreDir?: string | ((dataDir: string) => string)
  failCreate?: boolean
}) {
  const root = makeTempDir('coca-pr1c-')
  const dataDir = path.join(root, 'data')
  const agentDir = path.join(root, 'agent')
  const repoDir = path.join(root, 'repo')
  const nonGitDir = path.join(root, 'plain')
  const storeDir =
    typeof opts?.worktreeStoreDir === 'function'
      ? opts.worktreeStoreDir(dataDir)
      : (opts?.worktreeStoreDir ?? path.join(root, 'worktrees'))
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(agentDir, { recursive: true })
  fs.mkdirSync(nonGitDir, { recursive: true })
  initGitRepo(repoDir)
  const db = await openUnifiedDatabase(path.join(dataDir, 'coca.sqlite'))
  openDbs.push(db)
  const sessionIndex = await SessionIndexStore.open(db.db)
  await sessionIndex.upsertWorkspace(repoDir)
  await sessionIndex.upsertWorkspace(nonGitDir)
  const fakeHarness = makeFakeHarness()
  const opsDeps: BackgroundOpsDeps = {
    getHarness: async () => fakeHarness as unknown as MultiDurableHarness,
    // SAFETY: test double supplies only the models/runtime methods exercised by createBackgroundConversation.
    getModelsRuntime: async () => makeFauxRuntime() as unknown as OpenPiModelsRuntime,
    sessionIndex,
    getAgentDir: () => agentDir,
    assertOpen: () => undefined,
  }
  const convOps = createStatelessConversationOps(opsDeps)
  const createBackground = opts?.failCreate
    ? vi.fn(async () => {
        throw new Error('simulated failure')
      })
    : vi.fn((input) => createBackgroundConversation(opsDeps, input))
  const host = {
    createBackgroundConversation: createBackground,
    openConversationMeta: (id: number) => convOps.openConversationMeta(id),
    abortConversation: async () => undefined,
    onWorkspaceTrustChanged: async () => undefined,
    removeActivityEntry: async () => null,
    restoreActivityEntry: async () => undefined,
  } as unknown as DurableMainHost
  const rpc = createRpcDispatcher({
    methods: new Map(
      buildSessionRpcMethods({
        dataDir,
        version: '0.13.0',
        worktreeStoreDir: storeDir,
        sessionIndex,
        host,
        // SAFETY: sessions.createWorktree and sessions.delete do not invoke uiEvents.
        uiEvents: {} as unknown as DaemonUiEventController,
        isControlEnabled: () => opts?.controlEnabled ?? true,
        onSessionIndexChanged: () => undefined,
        onNotificationsChanged: async () => undefined,
      })
    ),
    isControlEnabled: () => opts?.controlEnabled ?? true,
    resolveDeviceRole: async (id) => (id === 1 ? 'viewer' : 'owner'),
  })
  return { root, dataDir, repoDir, nonGitDir, storeDir, sessionIndex, rpc }
}

afterEach(async () => {
  while (openDbs.length > 0) await openDbs.pop()?.close()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('PR 1c daemon sessions.createWorktree RPC', () => {
  it('enforces auth, remote, registration, git repo, branch, and store boundary guards', async () => {
    const env = await setupEnv()
    const outside = makeTempDir('coca-unreg-')
    const send = (r: typeof env.rpc, body: Record<string, unknown>, deviceId = 2) =>
      r.dispatch('sessions.createWorktree', body, { deviceId })
    expect((await send(env.rpc, { cwd: env.repoDir }, 1)).status).toBe(403)
    expect((await send(env.rpc, { cwd: 'ssh://box/repo' })).status).toBe(400)
    expect((await send(env.rpc, { cwd: outside })).status).toBe(403)
    expect((await send(env.rpc, { cwd: env.nonGitDir })).status).toBe(400)
    expect(
      (await send(env.rpc, { cwd: env.repoDir, baseBranch: '--output=/tmp/pwn' })).status
    ).toBe(400)

    const disabled = await setupEnv({ controlEnabled: false })
    expect((await send(disabled.rpc, { cwd: disabled.repoDir })).status).toBe(403)

    const insideData = await setupEnv({ worktreeStoreDir: (d) => path.join(d, 'wt') })
    expect((await send(insideData.rpc, { cwd: insideData.repoDir })).status).toBe(403)

    const symTarget = makeTempDir('coca-sym-tgt-')
    const symStore = path.join(makeTempDir('coca-sym-parent-'), 'link-wt')
    fs.symlinkSync(symTarget, symStore)
    const symlinked = await setupEnv({ worktreeStoreDir: symStore })
    expect((await send(symlinked.rpc, { cwd: symlinked.repoDir })).status).toBe(403)

    const symAncestor = await setupEnv({ worktreeStoreDir: path.join(symStore, 'new-wt') })
    expect((await send(symAncestor.rpc, { cwd: symAncestor.repoDir })).status).toBe(403)

    if (process.platform !== 'win32') {
      const worldDir = makeTempDir('coca-ww-')
      fs.chmodSync(worldDir, 0o777)
      const wwEnv = await setupEnv({ worktreeStoreDir: path.join(worldDir, 'new-wt') })
      expect((await send(wwEnv.rpc, { cwd: wwEnv.repoDir })).status).toBe(403)
      fs.chmodSync(worldDir, 0o700)
    }
  })

  it('creates worktree, attaches rootCwd/branch in openMeta, authorizes cwd, rolls back, and preserves dirty deletes', async () => {
    const env = await setupEnv()
    const createdRes = await env.rpc.dispatch(
      'sessions.createWorktree',
      { cwd: env.repoDir },
      { deviceId: 2 }
    )
    expect(createdRes.status).toBe(200)
    const created = (
      createdRes.body as {
        data: {
          conversationId: number
          sessionPath: string
          cwd: string
          rootCwd: string
          worktreeBranch: string
        }
      }
    ).data
    expect(isWorktree(created.cwd)).toBe(true)
    expect(created.cwd.startsWith(env.storeDir)).toBe(true)
    expect(created.rootCwd).toBe(env.repoDir)
    expect(created.worktreeBranch).toMatch(/^coca\/[0-9a-f]{8}$/)
    expect(env.sessionIndex.getDurableWorkspacePath(created.sessionPath)).toBe(env.repoDir)
    const wtRow = await getSessionWorktree(env.sessionIndex.database, created.sessionPath)
    expect(wtRow?.worktreePath).toBe(created.cwd)

    const metaRes = await env.rpc.dispatch(
      'sessions.openMeta',
      { conversationId: created.conversationId },
      { deviceId: 2 }
    )
    expect(metaRes.status).toBe(200)
    expect((metaRes.body as { data: Record<string, unknown> }).data).toMatchObject({
      cwd: created.cwd,
      rootCwd: env.repoDir,
      worktreeBranch: created.worktreeBranch,
    })

    const auth = await resolveAuthorizedCwd(
      { dataDir: env.dataDir, sessionIndex: env.sessionIndex, db: env.sessionIndex.database },
      created.cwd
    )
    expect(auth).toMatchObject({ cwd: created.cwd, rootCwd: env.repoDir })

    fs.writeFileSync(path.join(created.cwd, 'dirty.txt'), 'keep')
    expect(
      (await env.rpc.dispatch('sessions.delete', { paths: [created.sessionPath] }, { deviceId: 2 }))
        .status
    ).toBe(200)
    expect(fs.existsSync(created.cwd)).toBe(true)

    const cleanRes = await env.rpc.dispatch(
      'sessions.createWorktree',
      { cwd: env.repoDir },
      { deviceId: 2 }
    )
    expect(cleanRes.status).toBe(200)
    const clean = (cleanRes.body as { data: { sessionPath: string; cwd: string } }).data
    expect(
      (await env.rpc.dispatch('sessions.delete', { paths: [clean.sessionPath] }, { deviceId: 2 }))
        .status
    ).toBe(200)
    expect(fs.existsSync(clean.cwd)).toBe(false)

    const failing = await setupEnv({ failCreate: true })
    const failRes = await failing.rpc.dispatch(
      'sessions.createWorktree',
      { cwd: failing.repoDir },
      { deviceId: 2 }
    )
    expect(failRes.status).toBe(400)
    expect(fs.existsSync(failing.storeDir) ? fs.readdirSync(failing.storeDir) : []).toEqual([])
    const branches = execFileSync('git', ['branch', '--list', 'coca/*'], {
      cwd: failing.repoDir,
      encoding: 'utf8',
    }).trim()
    expect(branches).toBe('')
  })
})
