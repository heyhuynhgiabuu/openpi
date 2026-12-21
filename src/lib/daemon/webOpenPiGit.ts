import { z } from 'zod'
import {
  agentReviewSummarySchema,
  fileTreeResultSchema,
  generateCommitMessageResultSchema,
  gitBranchBaseResultSchema,
  gitBranchInfoSchema,
  gitCheckoutBranchResultSchema,
  gitCreateBranchResultSchema,
  gitFileDiffSchema,
  gitHistoryResultSchema,
  gitRefsResultSchema,
  gitStashActionResultSchema,
  gitStatusResultSchema,
  gitSyncResultSchema,
  type AgentReviewSummary,
  type FileTreeResult,
  type GitBranchInfo,
  type GitChangedFile,
  type GitCheckoutBranchResult,
  type GitCreateBranchResult,
  type GitFileDiff,
  type GitHistoryResult,
  type GitRefsResult,
  type GitStashActionResult,
  type GitStatusResult,
  type GitSyncAction,
  type GitSyncResult,
} from '../ipc'
import type { WebTabState } from './webOpenPiState'
import { createWebGitRefresher } from './webGitRefresh'

const EMPTY_REVIEW: AgentReviewSummary = { changes: [] }
const diffMapSchema = z.record(z.string(), gitFileDiffSchema)
const hunkResultSchema = z.object({
  ok: z.boolean(),
  filePath: z.string(),
  output: z.string(),
})

function subscribeSet<T>(set: Set<T>, item: T): () => void {
  set.add(item)
  return () => {
    set.delete(item)
  }
}

export function createWebGitMethods(state: WebTabState) {
  const { client } = state
  const gitRefresher = createWebGitRefresher(state)

  const requireCwd = (cwd?: string): string => {
    const effective = cwd ?? state.activeCwd
    if (!effective) throw new Error('No active workspace selected')
    return effective
  }

  const readScoped = async <T>(
    explicitCwd: string | undefined,
    method: string,
    params: Record<string, unknown>,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>
  ): Promise<T | null> => {
    const expectedCwd = explicitCwd ?? state.activeCwd
    if (!expectedCwd) return null
    const expectedGen = state.cwdGeneration
    const result = await client.rpc(method, { cwd: expectedCwd, ...params }, schema)
    if (
      explicitCwd === undefined &&
      (state.activeCwd !== expectedCwd || state.cwdGeneration !== expectedGen)
    ) {
      return null
    }
    return result
  }

  const reviewScope = (): { cwd: string; conversationId: number; gen: number } | null => {
    if (!state.activeCwd || state.activeConversationId === null) return null
    return {
      cwd: state.activeCwd,
      conversationId: state.activeConversationId,
      gen: state.reviewGeneration,
    }
  }

  let reviewCallSeq = 0

  const callReview = async (
    method: string,
    extra: Record<string, unknown> = {}
  ): Promise<AgentReviewSummary> => {
    const scope = reviewScope()
    if (!scope) return EMPTY_REVIEW
    const { gen, ...rpcScope } = scope
    const callSeq = ++reviewCallSeq
    const result = await client.rpc(method, { ...rpcScope, ...extra }, agentReviewSummarySchema)
    if (state.reviewGeneration !== gen || callSeq !== reviewCallSeq) {
      return state.lastReviewSummary
    }
    state.lastReviewSummary = result
    return result
  }

  // Re-fetch active conversation review summary on switch when a Review panel is listening.
  state.activeSessionChanged.add(() => {
    if (state.agentReviewChanged.size === 0) return
    const scope = reviewScope()
    if (!scope) {
      state.lastReviewSummary = EMPTY_REVIEW
      for (const cb of [...state.agentReviewChanged]) cb(EMPTY_REVIEW)
      return
    }
    const { gen, ...rpcScope } = scope
    const callSeq = ++reviewCallSeq
    void client
      .rpc('agentReview.list', rpcScope, agentReviewSummarySchema)
      .then((summary) => {
        if (state.reviewGeneration === gen && callSeq === reviewCallSeq) {
          state.lastReviewSummary = summary
          for (const cb of [...state.agentReviewChanged]) cb(summary)
        }
      })
      .catch(() => undefined)
  })

  return {
    getGitBranch: async (cwd: string): Promise<GitBranchInfo> => {
      if (!cwd) return { branch: null }
      return client.rpc('git.branch', { cwd }, gitBranchInfoSchema)
    },

    getGitRemoteUrl: (): Promise<string | null> =>
      readScoped(undefined, 'git.remoteUrl', {}, z.string().nullable()),

    notifyGitPanelMounted: (): void => gitRefresher.notifyMounted(),

    git: {
      getStatus: (cwd?: string): Promise<GitStatusResult | null> =>
        readScoped(cwd, 'git.status', {}, gitStatusResultSchema.nullable()),

      getDiff: (
        filePath: string,
        cwd?: string,
        options?: { scope?: 'unstaged' | 'staged' | 'branch' | 'auto'; baseBranch?: string }
      ): Promise<GitFileDiff | null> => {
        const params: Record<string, unknown> = { path: filePath }
        if (options?.scope !== undefined) params.scope = options.scope
        if (options?.baseBranch !== undefined) params.baseBranch = options.baseBranch
        return readScoped(cwd, 'git.diff', params, gitFileDiffSchema.nullable())
      },

      stage: async (filePath: string): Promise<void> => {
        await client.rpc('git.stage', { cwd: requireCwd(), path: filePath })
      },

      unstage: async (filePath: string): Promise<void> => {
        await client.rpc('git.unstage', { cwd: requireCwd(), path: filePath })
      },

      commit: async (
        paths: string[],
        message: string,
        push = false,
        options: { amend?: boolean; signoff?: boolean } = {}
      ): Promise<void> => {
        await client.rpc('git.commit', {
          cwd: requireCwd(),
          paths,
          message,
          push,
          amend: options.amend ?? false,
          signoff: options.signoff ?? false,
        })
      },

      discard: async (filePath: string): Promise<void> => {
        await client.rpc('git.discard', { cwd: requireCwd(), path: filePath })
      },

      sync: (action: GitSyncAction): Promise<GitSyncResult | null> =>
        readScoped(undefined, 'git.sync', { action }, gitSyncResultSchema.nullable()),

      getRefs: (): Promise<GitRefsResult | null> =>
        readScoped(undefined, 'git.refs', {}, gitRefsResultSchema.nullable()),

      getHistory: (query = '', limit = 100): Promise<GitHistoryResult | null> =>
        readScoped(undefined, 'git.history', { query, limit }, gitHistoryResultSchema.nullable()),

      getCommitDiff: (
        hash: string,
        filePath?: string,
        cwd?: string
      ): Promise<GitFileDiff | null> => {
        const params: Record<string, unknown> = { hash }
        if (filePath !== undefined) params.path = filePath
        return readScoped(cwd, 'git.commitDiff', params, gitFileDiffSchema.nullable())
      },

      checkoutBranch: (branch: string): Promise<GitCheckoutBranchResult | null> =>
        readScoped(
          undefined,
          'git.checkoutBranch',
          { branch },
          gitCheckoutBranchResultSchema.nullable()
        ),

      createBranch: (name: string): Promise<GitCreateBranchResult | null> =>
        readScoped(undefined, 'git.createBranch', { name }, gitCreateBranchResultSchema.nullable()),

      stashApply: (index: number): Promise<GitStashActionResult | null> =>
        readScoped(undefined, 'git.stashApply', { index }, gitStashActionResultSchema.nullable()),

      stashPop: (index: number): Promise<GitStashActionResult | null> =>
        readScoped(undefined, 'git.stashPop', { index }, gitStashActionResultSchema.nullable()),

      stashDrop: (index: number): Promise<GitStashActionResult | null> =>
        readScoped(undefined, 'git.stashDrop', { index }, gitStashActionResultSchema.nullable()),

      onStatusChanged: (cb: (status: GitStatusResult) => void) => gitRefresher.subscribeStatus(cb),

      onFileTreeChanged: (cb: () => void) => subscribeSet(state.fileTreeChanged, cb),

      getFileTree: (cwd: string): Promise<FileTreeResult | null> =>
        readScoped(cwd, 'files.tree', {}, fileTreeResultSchema.nullable()),

      generateCommitMessage: (): Promise<{ message: string } | null> =>
        readScoped(
          undefined,
          'git.generateCommitMessage',
          {},
          generateCommitMessageResultSchema.nullable()
        ),

      onAgentChangedFiles: (cb: (payload: { count: number; files: GitChangedFile[] }) => void) =>
        subscribeSet(state.agentChangedFiles, cb),

      getGitStagedDiff: (cwd?: string): Promise<Record<string, GitFileDiff> | null> =>
        readScoped(cwd, 'git.stagedDiff', {}, diffMapSchema.nullable()),

      getGitBranchDiff: (
        baseBranch?: string,
        cwd?: string
      ): Promise<Record<string, GitFileDiff> | null> => {
        const params: Record<string, unknown> = {}
        if (baseBranch !== undefined) params.baseBranch = baseBranch
        return readScoped(cwd, 'git.branchDiff', params, diffMapSchema.nullable())
      },

      getGitBranchBase: (cwd?: string): Promise<{ base: string } | null> =>
        readScoped(cwd, 'git.branchBase', {}, gitBranchBaseResultSchema.nullable()),

      stageHunk: (payload: { path: string; hunkPatch: string; cwd?: string }) =>
        client.rpc(
          'git.stageHunk',
          { cwd: requireCwd(payload.cwd), path: payload.path, hunkPatch: payload.hunkPatch },
          hunkResultSchema
        ),

      unstageHunk: (payload: { path: string; hunkPatch: string; cwd?: string }) =>
        client.rpc(
          'git.unstageHunk',
          { cwd: requireCwd(payload.cwd), path: payload.path, hunkPatch: payload.hunkPatch },
          hunkResultSchema
        ),

      revertHunk: (payload: { path: string; hunkPatch: string; cwd?: string }) =>
        client.rpc(
          'git.revertHunk',
          { cwd: requireCwd(payload.cwd), path: payload.path, hunkPatch: payload.hunkPatch },
          hunkResultSchema
        ),
    },

    agentReview: {
      list: (): Promise<AgentReviewSummary> => callReview('agentReview.list'),
      keep: (id: string): Promise<AgentReviewSummary> => callReview('agentReview.keep', { id }),
      revert: (id: string): Promise<AgentReviewSummary> => callReview('agentReview.revert', { id }),
      keepHunk: (id: string, index: number): Promise<AgentReviewSummary> =>
        callReview('agentReview.keepHunk', { id, index }),
      revertHunk: (id: string, index: number): Promise<AgentReviewSummary> =>
        callReview('agentReview.revertHunk', { id, index }),
      revertAll: (): Promise<AgentReviewSummary> => callReview('agentReview.revertAll'),
      clear: (): Promise<AgentReviewSummary> => callReview('agentReview.clear'),
      onChanged: (cb: (payload: AgentReviewSummary) => void) =>
        subscribeSet(state.agentReviewChanged, cb),
    },
  }
}
