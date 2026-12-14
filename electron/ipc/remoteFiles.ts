import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  fileTreeResultSchema,
  IPC,
  type FileContent,
  type FileTreeResult,
  type ListDirectoryResult,
} from '../../src/lib/ipc'
import {
  isRemoteWorkspaceKey,
  parseWorkspaceLocation,
  remoteBasename,
} from '../../src/lib/workspaceLocation'
import { enrichTree, IGNORED_DIRS, MAX_FILE_TREE_NODES } from '../git/gitFileTree'
import { isWithinRemoteRoot, resolveWithinRemoteRoot } from '../git/remotePath'
import type * as GitHost from '../git/gitHost'
import { isNotGitRepoError } from '../git/gitInternal'
import { getRemoteGitFileStatusMap, type RemoteEnvProvider } from '../git/remoteGit'
import type { DurableMainHost } from '../session/durableMainHost'
import { buildFileTreeFromListing } from './remoteFileTree'

export { buildFileTreeFromListing }

const REMOTE_READ_LIMIT = 500_000

export const REMOTE_FILE_MUTATION_ERROR =
  'File mutations from the local editor are not enabled for remote SSH workspaces in Phase 9.2.'

export async function readRemoteWorkspaceFile(
  durableHost: RemoteEnvProvider | null,
  workspaceKey: string,
  relPath: string
): Promise<FileContent | null> {
  if (!durableHost) return null
  const loc = parseWorkspaceLocation(workspaceKey)
  if (loc.kind !== 'remote') return null
  const candidate = resolveWithinRemoteRoot(loc.remoteCwd, relPath)
  if (!candidate) return null
  const env = await durableHost.getRemoteExecutionEnv(loc.targetId, loc.remoteCwd)
  const [canonRoot, canonTarget] = await Promise.all([
    env.canonicalPath(loc.remoteCwd, BACKGROUND_CONTEXT),
    env.canonicalPath(candidate, BACKGROUND_CONTEXT),
  ])
  if (!canonRoot.ok || !canonTarget.ok) return null
  if (!isWithinRemoteRoot(canonRoot.value, canonTarget.value)) return null
  const info = await env.fileInfo(canonTarget.value, BACKGROUND_CONTEXT)
  if (!info.ok || info.value.kind !== 'file') return null
  if (info.value.size > REMOTE_READ_LIMIT) {
    return {
      content: `[File is ${(info.value.size / 1024).toFixed(1)} KB, exceeding the 500 KB remote preview limit.]`,
      size: info.value.size,
      truncated: true,
    }
  }
  const read = await env.readTextFile(canonTarget.value, BACKGROUND_CONTEXT)
  if (!read.ok) return null
  const rawContent = read.value
  const size = Buffer.byteLength(rawContent, 'utf-8')
  if (size > REMOTE_READ_LIMIT) {
    return {
      content: `${rawContent.slice(0, REMOTE_READ_LIMIT)}\n… [file truncated]`,
      size,
      truncated: true,
    }
  }
  return { content: rawContent, size, truncated: false }
}

export async function listRemoteWorkspaceDir(
  durableHost: RemoteEnvProvider | null,
  workspaceKey: string,
  relPath: string
): Promise<ListDirectoryResult> {
  if (!durableHost) return []
  const loc = parseWorkspaceLocation(workspaceKey)
  if (loc.kind !== 'remote') return []
  const candidate = resolveWithinRemoteRoot(loc.remoteCwd, relPath)
  if (!candidate) return []
  const env = await durableHost.getRemoteExecutionEnv(loc.targetId, loc.remoteCwd)
  const [canonRoot, canonTarget] = await Promise.all([
    env.canonicalPath(loc.remoteCwd, BACKGROUND_CONTEXT),
    env.canonicalPath(candidate, BACKGROUND_CONTEXT),
  ])
  if (!canonRoot.ok || !canonTarget.ok) return []
  if (!isWithinRemoteRoot(canonRoot.value, canonTarget.value)) return []
  const listed = await env.listDir(canonTarget.value, BACKGROUND_CONTEXT)
  if (!listed.ok) return []
  const normRelPath = relPath.replace(/\\/g, '/')
  const entries: ListDirectoryResult = []
  for (const entry of listed.value) {
    if (
      !entry.name ||
      entry.name === '.' ||
      entry.name === '..' ||
      entry.name.includes('/') ||
      entry.name.includes('\\')
    ) {
      continue
    }
    if (entry.kind === 'directory') {
      entries.push({
        name: entry.name,
        path: path.posix.join(normRelPath, entry.name),
        isDirectory: true,
      })
      continue
    }
    if (entry.kind === 'file') {
      if (entry.name.endsWith('.md')) {
        entries.push({
          name: entry.name,
          path: path.posix.join(normRelPath, entry.name),
          isDirectory: false,
        })
      }
      continue
    }
    if (entry.kind !== 'symlink') continue
    const entryTarget = resolveWithinRemoteRoot(canonTarget.value, entry.name)
    if (!entryTarget) continue
    const realEntry = await env.canonicalPath(entryTarget, BACKGROUND_CONTEXT)
    if (!realEntry.ok || !isWithinRemoteRoot(canonRoot.value, realEntry.value)) continue
    const info = await env.fileInfo(realEntry.value, BACKGROUND_CONTEXT)
    if (!info.ok) continue
    const isDirectory = info.value.kind === 'directory'
    if (!isDirectory && (info.value.kind !== 'file' || !entry.name.endsWith('.md'))) continue
    entries.push({
      name: entry.name,
      path: path.posix.join(normRelPath, entry.name),
      isDirectory,
    })
  }
  return entries
}

export async function getRemoteWorkspaceFileTree(
  durableHost: RemoteEnvProvider | null,
  workspaceKey: string
): Promise<FileTreeResult | null> {
  if (!durableHost) return null
  const loc = parseWorkspaceLocation(workspaceKey)
  if (loc.kind !== 'remote') return null
  const env = await durableHost.getRemoteExecutionEnv(loc.targetId, loc.remoteCwd)
  const canonRoot = await env.canonicalPath(loc.remoteCwd, BACKGROUND_CONTEXT)
  if (!canonRoot.ok) return null
  const rootName = remoteBasename(loc.remoteCwd)

  if (env.listFiles) {
    const listed = await env.listFiles(
      canonRoot.value,
      {
        hidden: true,
        gitignore: true,
        exclude: [...IGNORED_DIRS],
        maxEntries: MAX_FILE_TREE_NODES,
        timeoutMs: 10_000,
      },
      BACKGROUND_CONTEXT
    )
    if (listed.ok) {
      return buildFileTreeFromListing(rootName, listed.value.entries)
    }
    if (listed.error.code !== 'not_supported') return null
  }
  const dir = await env.listDir(canonRoot.value, BACKGROUND_CONTEXT)
  if (!dir.ok) return null
  return buildFileTreeFromListing(
    rootName,
    dir.value.map((entry) => ({ path: entry.name, kind: entry.kind }))
  )
}

export function registerFileTreeIpc(deps: {
  ipcMain: { handle: (channel: string, listener: () => Promise<FileTreeResult | null>) => void }
  getLocalCwd: () => string | null
  getActiveWorkspace?: () => string | null
  getDurableMainHost?: () => DurableMainHost | null
  getGitHost: () => Promise<Pick<typeof GitHost, 'getFileTree' | 'getGitStatus'>>
}): void {
  deps.ipcMain.handle(IPC.GIT_FILE_TREE, async (): Promise<FileTreeResult | null> => {
    const activeWorkspace = deps.getActiveWorkspace?.() ?? null
    if (activeWorkspace && isRemoteWorkspaceKey(activeWorkspace)) {
      const durableHost = deps.getDurableMainHost?.() ?? null
      const remoteTree = await getRemoteWorkspaceFileTree(durableHost, activeWorkspace)
      if (!remoteTree) return null
      const statusMap = await getRemoteGitFileStatusMap(durableHost, activeWorkspace).catch(
        () => null
      )
      return fileTreeResultSchema.parse(statusMap ? enrichTree(remoteTree, statusMap) : remoteTree)
    }
    const cwd = deps.getLocalCwd()
    if (!cwd) return null
    const git = await deps.getGitHost()
    const tree = git.getFileTree(cwd)
    const status = await git.getGitStatus(cwd).catch((err: unknown) => {
      if (!isNotGitRepoError(err)) {
        console.warn('[openpi:git-file-tree] git status unavailable', cwd, err)
      }
      return null
    })
    if (!status) return fileTreeResultSchema.parse(tree)
    const statusMap = new Map<string, string>()
    for (const file of status.files) statusMap.set(file.path, file.status)
    return fileTreeResultSchema.parse(enrichTree(tree, statusMap))
  })
}
