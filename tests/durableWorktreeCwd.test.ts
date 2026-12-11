import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { SidecarMessage } from '../electron/pi/hostProtocol'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../electron/session/durableMainHost'
import { parseDurableSessionPath } from '../electron/session/durablePath'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { upsertSessionWorktree } from '../electron/session/worktreeStore'
import { resolveDurableSessionCwd } from '../electron/session/durableOpen'

const fauxHolder: {
  faux: ReturnType<typeof fauxProvider> | null
  reasoningModelId: string | null
} = vi.hoisted(() => ({ faux: null, reasoningModelId: null }))

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  },
}))

vi.mock('../electron/session/durableMainLifecycle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/session/durableMainLifecycle')>()
  return {
    ...actual,
    openMainModelsRuntime: async () => {
      const faux = fauxProvider({
        models: [
          { id: 'faux-base', reasoning: false },
          { id: 'faux-reason', reasoning: true },
        ],
      })
      fauxHolder.faux = faux
      fauxHolder.reasoningModelId = 'faux-reason'
      const models = createModels()
      models.setProvider(faux.provider)
      const primary = faux.getModel('faux-base')
      if (!primary) throw new Error('missing primary faux model')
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

const bashResultSchema = z.object({ output: z.string() })

/**
 * A worktree session must keep running tools in its worktree after any re-open (history page,
 * export). Before the fix, re-opens passed the repo root and `openTrackedConversation` overwrote
 * the tracked cwd with it.
 */
describe('durable worktree cwd across re-open', () => {
  let rootDir: string
  let repo: string
  let worktree: string
  let unified: UnifiedDatabase | null = null
  let host: DurableMainHost | null = null
  let index: SessionIndexStore | null = null

  beforeEach(async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-wt-cwd-'))
    repo = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'repo-')))
    worktree = fs.realpathSync.native(fs.mkdtempSync(path.join(rootDir, 'wt-')))
    fs.mkdirSync(path.join(repo, '.git'))
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${repo}/.git/worktrees/wt\n`)
    const agentDir = path.join(rootDir, 'agent')
    fs.mkdirSync(agentDir, { recursive: true })
    unified = await openUnifiedDatabase(path.join(rootDir, 'openpi.sqlite'))
    index = await SessionIndexStore.open(unified.db)
    host = createDurableMainHost({
      unifiedDb: unified,
      sessionIndex: index,
      getAgentDir: () => agentDir,
      emitSidecarMessage: () => undefined,
      emitLoginEvent: () => undefined,
      log: () => undefined,
    })
  })

  afterEach(async () => {
    await host?.close().catch(() => undefined)
    await unified?.close().catch(() => undefined)
    host = null
    unified = null
    index = null
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  async function cwdOf(h: DurableMainHost, requestId: string): Promise<string> {
    const res = await h.requestCommand<Extract<SidecarMessage, { type: 'bash_result' }>>({
      type: 'execute_bash',
      requestId,
      // Node prints a native path; Git Bash `pwd` on Windows prints `/c/...`.
      command: 'node -p "process.cwd()"',
    })
    return bashResultSchema.parse(res.result).output.trim()
  }

  async function startWorktreeSession(h: DurableMainHost, store: SessionIndexStore) {
    const ready = await h.startSession(worktree, { workspacePath: repo })
    const sessionFile = ready.sessionFile ?? ''
    await upsertSessionWorktree(store.database, {
      sessionPath: sessionFile,
      rootCwd: repo,
      worktreePath: worktree,
      branchName: 'openpi/wt',
      createdAt: Date.now(),
    })
    const conversationId = parseDurableSessionPath(sessionFile)
    if (conversationId === null) throw new Error(`not a durable session: ${sessionFile}`)
    return conversationId
  }

  it('keeps running in the worktree after a history page and an export re-open it', async () => {
    if (!host || !index) throw new Error('host not opened')
    const conversationId = await startWorktreeSession(host, index)
    expect(await index.getSessionWorkspace(`durable://${conversationId}`)).toBe(repo)
    expect(await cwdOf(host, 'before')).toBe(worktree)

    await host.getSessionHistoryPage(conversationId)
    expect(await cwdOf(host, 'after-history')).toBe(worktree)

    await host.exportConversation(conversationId, path.join(rootDir, 'export.jsonl'))
    expect(await cwdOf(host, 'after-export')).toBe(worktree)
  })

  it('falls back to the workspace when the recorded worktree is gone', async () => {
    if (!host || !index) throw new Error('host not opened')
    const conversationId = await startWorktreeSession(host, index)
    fs.rmSync(path.join(worktree, '.git'))

    expect(await resolveDurableSessionCwd(index, conversationId, conversationId)).toBe(repo)
  })

  it("uses the root conversation's worktree for a branch without its own record", async () => {
    if (!host || !index) throw new Error('host not opened')
    const rootId = await startWorktreeSession(host, index)

    expect(await resolveDurableSessionCwd(index, rootId + 1000, rootId)).toBe(worktree)
  })
})
