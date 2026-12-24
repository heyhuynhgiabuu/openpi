import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveAuthorizedCwd } from '../daemon/rpc/authorizedCwd'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildSessionRpcMethods } from '../daemon/rpc/sessionMethods'
import type { DaemonUiEventController } from '../daemon/runtimeUiEvents'
import { isLinkedWorktreeOf } from '../server/git/worktree'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../server/session/durableMainHost'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { upsertSessionWorktree } from '../server/session/worktreeStore'
import { createTestCredentialCipher } from './helpers/testCipher'

const fauxHolder: { faux: ReturnType<typeof fauxProvider> | null } = vi.hoisted(() => ({
  faux: null,
}))

vi.mock('../server/session/durableMainLifecycle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/session/durableMainLifecycle')>()
  return {
    ...actual,
    openMainModelsRuntime: async () => {
      const faux = fauxProvider({ models: [{ id: 'faux-base', reasoning: false }] })
      fauxHolder.faux = faux
      const models = createModels()
      models.setProvider(faux.provider)
      const primary = faux.getModel('faux-base')
      if (!primary) throw new Error('missing faux model')
      return {
        models,
        chooseModel: async () => ({
          provider: primary.provider,
          modelId: primary.id,
          model: primary,
        }),
        getProviders: async () => [],
        setApiKey: async () => undefined,
        removeApiKey: async () => undefined,
        reload: async () => undefined,
        diagnostics: () => [],
      }
    },
  }
})

const tempDirs: string[] = []
let activeDb: UnifiedDatabase | null = null
let activeHost: DurableMainHost | null = null

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function initTrustedRepo(repoDir: string): void {
  fs.mkdirSync(path.join(repoDir, '.pi', 'prompts'), { recursive: true })
  fs.writeFileSync(path.join(repoDir, 'AGENTS.md'), 'COCA_WT_TRUST_MARKER_1C\n')
  fs.writeFileSync(path.join(repoDir, '.pi', 'prompts', 'wt-check.md'), 'Run worktree check\n')
  fs.writeFileSync(path.join(repoDir, '.pi', 'settings.json'), JSON.stringify({}))
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir })
  execFileSync('git', ['add', 'AGENTS.md', '.pi/prompts/wt-check.md', '.pi/settings.json'], {
    cwd: repoDir,
  })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })
}

afterEach(async () => {
  await activeHost?.close().catch(() => undefined)
  await activeDb?.close().catch(() => undefined)
  activeHost = null
  activeDb = null
  fauxHolder.faux = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('PR 1c manifest-verified worktree trust inheritance', () => {
  it('loads AGENTS.md and project prompts in trusted worktrees and fails closed on tampering, revoke, or delete', async () => {
    const root = makeTempDir('coca-wt-trust-')
    const dataDir = path.join(root, 'data')
    const agentDir = path.join(root, 'agent')
    const repo = path.join(root, 'repo')
    const storeDir = path.join(root, 'worktrees')
    fs.mkdirSync(dataDir, { recursive: true })
    fs.mkdirSync(agentDir, { recursive: true })
    initTrustedRepo(repo)

    activeDb = await openUnifiedDatabase(path.join(dataDir, 'coca.sqlite'))
    const sessionIndex = await SessionIndexStore.open(activeDb.db)
    await sessionIndex.upsertWorkspace(repo)
    await sessionIndex.setWorkspaceTrust(repo, true)
    activeHost = createDurableMainHost({
      unifiedDb: activeDb,
      sessionIndex,
      credentialCipher: createTestCredentialCipher(),
      getAgentDir: () => agentDir,
      emitSidecarMessage: () => undefined,
      emitLoginEvent: () => undefined,
      log: () => undefined,
    })
    const host = activeHost
    const rpc = createRpcDispatcher({
      methods: new Map(
        buildSessionRpcMethods({
          dataDir,
          version: '0.13.0',
          worktreeStoreDir: storeDir,
          sessionIndex,
          host,
          // SAFETY: RPCs invoked below never touch uiEvents.
          uiEvents: {} as unknown as DaemonUiEventController,
          isControlEnabled: () => true,
          onSessionIndexChanged: () => undefined,
          onNotificationsChanged: async () => undefined,
        })
      ),
      isControlEnabled: () => true,
      resolveDeviceRole: async () => 'owner',
    })

    const createRes = await rpc.dispatch('sessions.createWorktree', { cwd: repo }, { deviceId: 1 })
    expect(createRes.status).toBe(200)
    const wt = (
      createRes.body as { data: { conversationId: number; sessionPath: string; cwd: string } }
    ).data
    expect(sessionIndex.isWorkspaceTrusted(wt.cwd)).toBe(true)

    const cmds = await host.listSlashCommands(wt.cwd)
    expect(cmds.some((c) => c.name.includes('wt-check'))).toBe(true)

    let seenContext = ''
    fauxHolder.faux?.setResponses([
      (context) => {
        seenContext = JSON.stringify(context)
        return fauxAssistantMessage([fauxText('ok')], { stopReason: 'stop' })
      },
    ])
    await host.submitConversationInput(wt.conversationId, 'prompt', 'hello', 'req-wt-trust')
    await vi.waitFor(() => expect(seenContext).toContain('COCA_WT_TRUST_MARKER_1C'), {
      timeout: 10_000,
    })

    // Tampering executable project config in worktree immediately breaks inherited trust.
    fs.writeFileSync(
      path.join(wt.cwd, '.pi', 'settings.json'),
      JSON.stringify({ defaultProvider: 'tampered' })
    )
    expect(sessionIndex.isWorkspaceTrusted(wt.cwd)).toBe(false)
    expect(sessionIndex.getWorkspaceTrustMismatch(wt.cwd)).toContain('settings')
    await host.onWorkspaceTrustChanged(wt.cwd)
    const untrustedCmds = await host.listSlashCommands(wt.cwd)
    expect(untrustedCmds.some((c) => c.name.includes('wt-check'))).toBe(false)

    // Revoking root trust flips a clean matching worktree untrusted.
    const cleanRes = await rpc.dispatch('sessions.createWorktree', { cwd: repo }, { deviceId: 1 })
    expect(cleanRes.status).toBe(200)
    const clean = (cleanRes.body as { data: { sessionPath: string; cwd: string } }).data
    expect(sessionIndex.isWorkspaceTrusted(clean.cwd)).toBe(true)
    expect(
      (await rpc.dispatch('workspaces.setTrust', { cwd: repo, trusted: false }, { deviceId: 1 }))
        .status
    ).toBe(200)
    expect(sessionIndex.isWorkspaceTrusted(clean.cwd)).toBe(false)
    expect((await host.listSlashCommands(clean.cwd)).some((c) => c.name.includes('wt-check'))).toBe(
      false
    )

    // Re-trust root, dirty a worktree, delete its session: dir stays on disk but loses trust.
    await rpc.dispatch('workspaces.setTrust', { cwd: repo, trusted: true }, { deviceId: 1 })
    expect(sessionIndex.isWorkspaceTrusted(clean.cwd)).toBe(true)
    fs.writeFileSync(path.join(clean.cwd, 'dirty.txt'), 'keep')
    expect(
      (await rpc.dispatch('sessions.delete', { paths: [clean.sessionPath] }, { deviceId: 1 }))
        .status
    ).toBe(200)
    expect(fs.existsSync(clean.cwd)).toBe(true)
    expect(sessionIndex.isWorkspaceTrusted(clean.cwd)).toBe(false)

    // Standalone .git clone or symlink replacing a worktree path must never inherit root trust.
    const cloneDir = path.join(root, 'standalone-clone')
    initTrustedRepo(cloneDir)
    const symClone = path.join(root, 'symlinked-wt')
    fs.symlinkSync(cloneDir, symClone)
    for (const [idx, fakePath] of [cloneDir, symClone].entries()) {
      const sp = `durable://${900 + idx}`
      await sessionIndex.upsertDurableSession({
        path: sp,
        sessionId: `durable-${900 + idx}`,
        cwd: fakePath,
        workspacePath: repo,
        title: 'fake',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        durableConversationId: 900 + idx,
      })
      await upsertSessionWorktree(sessionIndex.database, {
        sessionPath: sp,
        rootCwd: repo,
        worktreePath: fakePath,
        branchName: 'coca/fake',
        createdAt: Date.now(),
      })
    }
    await sessionIndex.refreshWorktreeRoots()
    expect(sessionIndex.isWorkspaceTrusted(cloneDir)).toBe(false)
    expect(sessionIndex.isWorkspaceTrusted(symClone)).toBe(false)
    await expect(
      resolveAuthorizedCwd({ dataDir, sessionIndex, db: sessionIndex.database }, cloneDir)
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      resolveAuthorizedCwd({ dataDir, sessionIndex, db: sessionIndex.database }, symClone)
    ).rejects.toMatchObject({ status: 403 })
    const tamperedAuth = await resolveAuthorizedCwd(
      { dataDir, sessionIndex, db: sessionIndex.database },
      wt.cwd
    )
    expect(tamperedAuth.trusted).toBe(false)

    // Bidirectional isLinkedWorktreeOf rejects subdir gitdir, leading garbage, and forged dir.
    expect(isLinkedWorktreeOf(wt.cwd, repo)).toBe(true)
    const realGitDir = fs
      .readFileSync(path.join(wt.cwd, '.git'), 'utf8')
      .trim()
      .replace(/^gitdir:\s*/, '')
    const forgedDir = path.join(root, 'forged-wt')
    fs.mkdirSync(forgedDir, { recursive: true })
    fs.mkdirSync(path.join(realGitDir, 'logs'), { recursive: true })
    fs.writeFileSync(path.join(forgedDir, '.git'), `gitdir: ${realGitDir}\n`)
    expect(isLinkedWorktreeOf(forgedDir, repo)).toBe(false)
    fs.writeFileSync(path.join(forgedDir, '.git'), `gitdir: ${path.join(realGitDir, 'logs')}\n`)
    expect(isLinkedWorktreeOf(forgedDir, repo)).toBe(false)
    fs.writeFileSync(path.join(forgedDir, '.git'), `garbage\ngitdir: ${realGitDir}\n`)
    expect(isLinkedWorktreeOf(forgedDir, repo)).toBe(false)
    expect(isLinkedWorktreeOf(cloneDir, repo)).toBe(false)
    expect(isLinkedWorktreeOf(symClone, repo)).toBe(false)

    // Linked-worktree root and --separate-git-dir root resolve common git dir properly.
    const nestedWt = path.join(root, 'nested-wt')
    execFileSync('git', ['worktree', 'add', '-b', 'coca/nested', nestedWt, 'HEAD'], {
      cwd: wt.cwd,
      stdio: 'ignore',
    })
    expect(isLinkedWorktreeOf(nestedWt, wt.cwd)).toBe(true)
    const sepRepo = path.join(root, 'sep-repo')
    const sepGitDir = path.join(root, 'sep-gitdir')
    const sepWt = path.join(root, 'sep-wt')
    fs.mkdirSync(sepRepo, { recursive: true })
    execFileSync('git', ['init', '-b', 'main', `--separate-git-dir=${sepGitDir}`], {
      cwd: sepRepo,
      stdio: 'ignore',
    })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: sepRepo })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: sepRepo })
    fs.writeFileSync(path.join(sepRepo, 'README.md'), 'sep\n')
    execFileSync('git', ['add', 'README.md'], { cwd: sepRepo })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: sepRepo, stdio: 'ignore' })
    execFileSync('git', ['worktree', 'add', '-b', 'coca/sep', sepWt, 'HEAD'], {
      cwd: sepRepo,
      stdio: 'ignore',
    })
    expect(isLinkedWorktreeOf(sepWt, sepRepo)).toBe(true)
  }, 30_000)
})
