import path from 'node:path'
import type { IpcMain } from 'electron'
import type { GitBranchInfo, WorkspaceSummaryInfo, WorkspaceTrustResult } from '../../src/lib/ipc'
import {
  gitBranchSchema,
  IPC,
  pathProtectionRequestSchema,
  pathProtectionResultSchema,
  workspaceSummaryInfoSchema,
  workspaceSummaryRequestSchema,
  workspaceTrustRequestSchema,
  workspaceTrustResultSchema,
} from '../../src/lib/ipc'
import {
  displayNameForWorkspaceLocation,
  isRemoteWorkspaceKey,
} from '../../src/lib/workspaceLocation'
import type * as GitHost from '../git/gitHost'
import { getRemoteGitBranch } from '../git/remoteGit'
import type * as CustomizationsHost from '../services/customizations'
import { checkProtectedPath } from '../services/protectedPaths'
import {
  computeWorkspaceTrustManifest,
  serializeTrustManifest,
} from '../services/workspaceTrustManifest'
import type { DurableMainHost } from '../session/durableMainHost'
import type { SessionIndexStore } from '../session/sessionIndex'

interface ConfirmMutationOptions {
  title: string
  message: string
  detail: string
}

interface WorkspacesIpcDeps {
  ipcMain: IpcMain
  getCwd: () => string | null
  getGitHost: () => Promise<typeof GitHost>
  getDurableMainHost?: () => DurableMainHost | null
  getSessionIndex: () => SessionIndexStore | null
  getCustomizationsHost: () => Promise<typeof CustomizationsHost>
  getAgentDir: () => string
  confirmHighRiskMutation: (options: ConfirmMutationOptions) => Promise<boolean>
}

async function authorizeWorkspace(deps: WorkspacesIpcDeps, submittedCwd: string): Promise<string> {
  if (isRemoteWorkspaceKey(submittedCwd)) {
    const active = deps.getCwd()
    if (active === submittedCwd) return active
    const workspaces = (await deps.getSessionIndex()?.listWorkspaces()) ?? []
    const known = workspaces.find((workspace) => workspace.path === submittedCwd)
    if (known) return known.path
    throw new Error('Unknown workspace')
  }
  const candidate = path.resolve(submittedCwd)
  const active = deps.getCwd()
  if (active && !isRemoteWorkspaceKey(active) && path.resolve(active) === candidate) return active
  const workspaces = (await deps.getSessionIndex()?.listWorkspaces()) ?? []
  const known = workspaces.find(
    (workspace) =>
      !isRemoteWorkspaceKey(workspace.path) && path.resolve(workspace.path) === candidate
  )
  if (known) return known.path
  throw new Error('Unknown workspace')
}

export function registerWorkspacesIpc(deps: WorkspacesIpcDeps): void {
  deps.ipcMain.handle(IPC.GET_GIT_BRANCH, async (_event, raw: unknown): Promise<GitBranchInfo> => {
    const parsed = gitBranchSchema.parse(raw)
    const cwd = await authorizeWorkspace(deps, parsed.cwd)
    if (isRemoteWorkspaceKey(cwd)) {
      const branch = await getRemoteGitBranch(deps.getDurableMainHost?.() ?? null, cwd).catch(
        () => null
      )
      return { branch }
    }
    try {
      const { default: simpleGit } = await import('simple-git')
      const branch = await simpleGit({ baseDir: cwd }).branch(['--no-color'])
      return { branch: branch.current || null }
    } catch {
      return { branch: null }
    }
  })

  deps.ipcMain.handle(
    IPC.GET_WORKSPACE_SUMMARY,
    async (_event, raw: unknown): Promise<WorkspaceSummaryInfo> => {
      const parsed = workspaceSummaryRequestSchema.parse(raw)
      const cwd = await authorizeWorkspace(deps, parsed.cwd)
      if (isRemoteWorkspaceKey(cwd)) {
        return workspaceSummaryInfoSchema.parse({
          cwd,
          displayName: displayNameForWorkspaceLocation(cwd),
          branch: null,
          lastModifiedAt: null,
        })
      }
      const git = await deps.getGitHost()
      return workspaceSummaryInfoSchema.parse(await git.getWorkspaceSummary(cwd))
    }
  )

  deps.ipcMain.handle(
    IPC.SET_WORKSPACE_TRUST,
    async (_event, raw: unknown): Promise<WorkspaceTrustResult> => {
      const parsed = workspaceTrustRequestSchema.parse(raw)
      const cwd = await authorizeWorkspace(deps, parsed.cwd)
      const { trusted } = parsed
      const sessionIndex = deps.getSessionIndex()
      if (!sessionIndex) throw new Error('Session index is not ready')
      if (isRemoteWorkspaceKey(cwd)) {
        return workspaceTrustResultSchema.parse(await sessionIndex.setWorkspaceTrust(cwd, trusted))
      }
      let approvedManifestJson: string | undefined
      if (trusted && !sessionIndex.isWorkspaceTrusted(cwd)) {
        const manifest = computeWorkspaceTrustManifest(cwd)
        approvedManifestJson = serializeTrustManifest(manifest)
        const { discoverCustomizations } = await deps.getCustomizationsHost()
        const inventory = await discoverCustomizations({
          cwd,
          agentDir: deps.getAgentDir(),
          workspaceTrusted: false,
        })
        const projectExtensions = inventory.items.filter(
          (item) => item.type === 'extensions' && item.scope === 'project'
        )
        const lines = [
          ...manifest.summaryItems.map((item) => `• [${item.kind}] ${item.label}`),
          ...projectExtensions
            .filter((ext) => !manifest.summaryItems.some((m) => m.label.includes(ext.name)))
            .map((item) => `• [extension] ${item.name}: ${item.path ?? item.source}`),
        ]
        if (lines.length > 0) {
          const mismatch = sessionIndex.getWorkspaceTrustMismatch(cwd)
          const title =
            mismatch.length > 0 ? 'Re-trust modified workspace config?' : 'Trust workspace config?'
          const message =
            mismatch.length > 0
              ? `Executable project config changed (${mismatch.join(', ')}). Review and re-trust before running.`
              : 'Confirm workspace trust before enabling executable project resources (.pi/mcp.json, .pi/agents, .pi/extensions, .pi/settings.json).'
          const approved = await deps.confirmHighRiskMutation({
            title,
            message,
            detail: `This will allow ${lines.length} project resource${lines.length === 1 ? '' : 's'} to run:\n\n${lines.join('\n')}`,
          })
          if (!approved) {
            return workspaceTrustResultSchema.parse({ cwd, trusted: false, trustedAt: null })
          }
        }
      }
      const result = workspaceTrustResultSchema.parse(
        await sessionIndex.setWorkspaceTrust(cwd, trusted, approvedManifestJson)
      )
      await deps.getDurableMainHost?.()?.onWorkspaceTrustChanged(cwd)
      return result
    }
  )

  deps.ipcMain.handle(IPC.CHECK_PATH_PROTECTION, async (_event, raw: unknown) => {
    const { path: targetPath, workspacePath: submittedWorkspace } =
      pathProtectionRequestSchema.parse(raw)
    const workspacePath = submittedWorkspace
      ? await authorizeWorkspace(deps, submittedWorkspace)
      : deps.getCwd()
    if (workspacePath && isRemoteWorkspaceKey(workspacePath)) {
      return pathProtectionResultSchema.parse({
        protected: false,
        level: null,
        rule: null,
        reason: null,
      })
    }
    const violation = checkProtectedPath(targetPath, workspacePath)
    return pathProtectionResultSchema.parse({
      protected: violation !== null,
      level: violation?.level ?? null,
      rule: violation?.rule ?? null,
      reason: violation?.reason ?? null,
    })
  })
}
