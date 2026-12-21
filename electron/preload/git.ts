import { ipcRenderer } from 'electron'
import type {
  AgentReviewSummary,
  FffFileResult,
  FffGrepMatch,
  FileContent,
  FileTreeResult,
  GitBranchInfo,
  GitChangedFile,
  GitCheckoutBranchResult,
  GitCreateBranchResult,
  GitFileDiff,
  GitHistoryResult,
  GitRefsResult,
  GitStashActionResult,
  GitStatusResult,
  GitSyncAction,
  GitSyncResult,
  SetHtmlPreviewResult,
} from '../../src/lib/ipc'
import { IPC } from '../../src/lib/ipc'

export const gitApi = {
  getGitBranch: (cwd: string): Promise<GitBranchInfo> =>
    ipcRenderer.invoke(IPC.GET_GIT_BRANCH, { cwd }),
  notifyGitPanelMounted: (): void => ipcRenderer.send(IPC.GIT_PANEL_MOUNTED),

  git: {
    getStatus: (cwd?: string): Promise<GitStatusResult | null> =>
      ipcRenderer.invoke(IPC.GIT_STATUS, cwd),
    getDiff: (
      filePath: string,
      cwd?: string,
      options?: { scope?: 'unstaged' | 'staged' | 'branch' | 'auto'; baseBranch?: string }
    ): Promise<GitFileDiff | null> =>
      ipcRenderer.invoke(IPC.GIT_DIFF, { path: filePath, cwd, ...options }),
    stage: (filePath: string): Promise<void> =>
      ipcRenderer.invoke(IPC.GIT_STAGE, { path: filePath }),
    unstage: (filePath: string): Promise<void> =>
      ipcRenderer.invoke(IPC.GIT_UNSTAGE, { path: filePath }),
    commit: (
      paths: string[],
      message: string,
      push = false,
      options: { amend?: boolean; signoff?: boolean } = {}
    ): Promise<void> => ipcRenderer.invoke(IPC.GIT_COMMIT, { paths, message, push, ...options }),
    discard: (filePath: string): Promise<void> =>
      ipcRenderer.invoke(IPC.GIT_DISCARD, { path: filePath }),
    sync: (action: GitSyncAction): Promise<GitSyncResult | null> =>
      ipcRenderer.invoke(IPC.GIT_SYNC, { action }),
    getRefs: (): Promise<GitRefsResult | null> => ipcRenderer.invoke(IPC.GIT_REFS),
    getHistory: (query = '', limit = 100): Promise<GitHistoryResult | null> =>
      ipcRenderer.invoke(IPC.GIT_HISTORY, { query, limit }),
    getCommitDiff: (hash: string, path?: string, cwd?: string): Promise<GitFileDiff | null> =>
      ipcRenderer.invoke(IPC.GIT_COMMIT_DIFF, cwd ? { hash, path, cwd } : { hash, path }),
    checkoutBranch: (branch: string): Promise<GitCheckoutBranchResult | null> =>
      ipcRenderer.invoke(IPC.GIT_CHECKOUT_BRANCH, { branch }),
    createBranch: (name: string): Promise<GitCreateBranchResult | null> =>
      ipcRenderer.invoke(IPC.GIT_CREATE_BRANCH, { name }),
    stashApply: (index: number): Promise<GitStashActionResult | null> =>
      ipcRenderer.invoke(IPC.GIT_STASH_APPLY, { index }),
    stashPop: (index: number): Promise<GitStashActionResult | null> =>
      ipcRenderer.invoke(IPC.GIT_STASH_POP, { index }),
    stashDrop: (index: number): Promise<GitStashActionResult | null> =>
      ipcRenderer.invoke(IPC.GIT_STASH_DROP, { index }),
    onStatusChanged: (cb: (status: GitStatusResult) => void) => {
      const handler = (_: Electron.IpcRendererEvent, s: GitStatusResult) => cb(s)
      ipcRenderer.on(IPC.GIT_STATUS_CHANGED, handler)
      return () => {
        ipcRenderer.removeListener(IPC.GIT_STATUS_CHANGED, handler)
      }
    },
    onFileTreeChanged: (cb: () => void) => {
      const handler = () => cb()
      ipcRenderer.on(IPC.FILE_TREE_CHANGED, handler)
      return () => {
        ipcRenderer.removeListener(IPC.FILE_TREE_CHANGED, handler)
      }
    },
    getFileTree: (cwd: string): Promise<FileTreeResult | null> =>
      ipcRenderer.invoke(IPC.GIT_FILE_TREE, cwd),
    generateCommitMessage: (): Promise<{ message: string } | null> =>
      ipcRenderer.invoke(IPC.GIT_GENERATE_COMMIT_MSG),
    onAgentChangedFiles: (cb: (payload: { count: number; files: GitChangedFile[] }) => void) => {
      const handler = (
        _: Electron.IpcRendererEvent,
        payload: { count: number; files: GitChangedFile[] }
      ) => cb(payload)
      ipcRenderer.on(IPC.AGENT_CHANGED_FILES, handler)
      return () => {
        ipcRenderer.removeListener(IPC.AGENT_CHANGED_FILES, handler)
      }
    },
    /* Phase 3: Scoped diffs */
    getGitStagedDiff: (cwd?: string): Promise<Record<string, GitFileDiff> | null> =>
      ipcRenderer.invoke(IPC.GIT_STAGED_DIFF, cwd ? { cwd } : {}),
    getGitBranchDiff: (
      baseBranch?: string,
      cwd?: string
    ): Promise<Record<string, GitFileDiff> | null> =>
      ipcRenderer.invoke(IPC.GIT_BRANCH_DIFF, { baseBranch, cwd }),
    getGitBranchBase: (cwd?: string): Promise<{ base: string } | null> =>
      ipcRenderer.invoke(IPC.GIT_BRANCH_BASE, cwd ? { cwd } : {}),
    /* Phase 3: Hunk-level operations */
    stageHunk: (payload: { path: string; hunkPatch: string; cwd?: string }) =>
      ipcRenderer.invoke(IPC.GIT_STAGE_HUNK, payload),
    unstageHunk: (payload: { path: string; hunkPatch: string; cwd?: string }) =>
      ipcRenderer.invoke(IPC.GIT_UNSTAGE_HUNK, payload),
    revertHunk: (payload: { path: string; hunkPatch: string; cwd?: string }) =>
      ipcRenderer.invoke(IPC.GIT_REVERT_HUNK, payload),
  },

  agentReview: {
    list: (): Promise<AgentReviewSummary> => ipcRenderer.invoke(IPC.AGENT_REVIEW_LIST),
    keep: (id: string): Promise<AgentReviewSummary> =>
      ipcRenderer.invoke(IPC.AGENT_REVIEW_KEEP, { id }),
    revert: (id: string): Promise<AgentReviewSummary> =>
      ipcRenderer.invoke(IPC.AGENT_REVIEW_REVERT, { id }),
    keepHunk: (id: string, index: number): Promise<AgentReviewSummary> =>
      ipcRenderer.invoke(IPC.AGENT_REVIEW_KEEP_HUNK, { id, index }),
    revertHunk: (id: string, index: number): Promise<AgentReviewSummary> =>
      ipcRenderer.invoke(IPC.AGENT_REVIEW_REVERT_HUNK, { id, index }),
    revertAll: (): Promise<AgentReviewSummary> => ipcRenderer.invoke(IPC.AGENT_REVIEW_REVERT_ALL),
    clear: (): Promise<AgentReviewSummary> => ipcRenderer.invoke(IPC.AGENT_REVIEW_CLEAR),

    onChanged: (cb: (payload: AgentReviewSummary) => void) => {
      const handler = (_: Electron.IpcRendererEvent, payload: AgentReviewSummary) => cb(payload)
      ipcRenderer.on(IPC.AGENT_REVIEW_CHANGED, handler)
      return () => {
        ipcRenderer.removeListener(IPC.AGENT_REVIEW_CHANGED, handler)
      }
    },
  },

  readFile: (relPath: string, cwd?: string): Promise<FileContent | null> =>
    ipcRenderer.invoke(IPC.READ_FILE, cwd ? { path: relPath, cwd } : { path: relPath }),
  writeFile: (relPath: string, content: string, cwd?: string): Promise<void> =>
    ipcRenderer.invoke(
      IPC.WRITE_FILE,
      cwd ? { path: relPath, content, cwd } : { path: relPath, content }
    ),
  deleteFile: (relPath: string, cwd?: string): Promise<{ trashed: boolean }> =>
    ipcRenderer.invoke(IPC.DELETE_FILE, cwd ? { path: relPath, cwd } : { path: relPath }),
  renameFile: (relPath: string, newName: string, cwd?: string): Promise<string> =>
    ipcRenderer.invoke(
      IPC.RENAME_FILE,
      cwd ? { path: relPath, newName, cwd } : { path: relPath, newName }
    ),
  copyFile: (relPath: string, target?: string, cwd?: string): Promise<string> =>
    ipcRenderer.invoke(
      IPC.COPY_FILE,
      cwd ? { path: relPath, target, cwd } : { path: relPath, target }
    ),
  formatFile: (relPath: string, cwd?: string): Promise<string> =>
    ipcRenderer.invoke(IPC.FORMAT_FILE, cwd ? { path: relPath, cwd } : { path: relPath }),
  revealFile: (relPath: string, cwd?: string): Promise<void> =>
    ipcRenderer.invoke(IPC.REVEAL_FILE, cwd ? { path: relPath, cwd } : { path: relPath }),
  setHtmlPreview: (html: string, previousToken?: string): Promise<SetHtmlPreviewResult> =>
    ipcRenderer.invoke(IPC.SET_HTML_PREVIEW, previousToken ? { html, previousToken } : { html }),
  disposeHtmlPreview: (token: string): Promise<void> =>
    ipcRenderer.invoke(IPC.DISPOSE_HTML_PREVIEW, { token }),
  getGitRemoteUrl: (): Promise<string | null> => ipcRenderer.invoke(IPC.GIT_REMOTE_URL),

  fff: {
    fileSearch: (
      query: string,
      pageSize: number | undefined,
      cwd: string
    ): Promise<FffFileResult[]> =>
      ipcRenderer.invoke(IPC.FFF_FILE_SEARCH, { query, pageSize, cwd }),
    grep: (
      query: string,
      opts?: {
        mode?: 'plain' | 'regex' | 'fuzzy'
        smartCase?: boolean
        maxMatchesPerFile?: number
        timeBudgetMs?: number
        cwd: string
      }
    ): Promise<FffGrepMatch[]> => ipcRenderer.invoke(IPC.FFF_GREP, { query, ...opts }),
  },
} as const
