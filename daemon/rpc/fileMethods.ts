import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  copyFileRequestSchema,
  deleteFileRequestSchema,
  fffFileSearchRequestSchema,
  fffGrepRequestSchema,
  fileTreeResultSchema,
  formatFileRequestSchema,
  listDirectoryRequestSchema,
  readFileRequestSchema,
  renameFileRequestSchema,
  writeFileRequestSchema,
  type FileContent,
  type ListDirectoryResult,
} from '../../src/lib/ipc'
import { enrichTree } from '../../electron/git/gitFileTree'
import { getFileTree, getGitStatus } from '../../electron/git/gitHost'
import { isGitMetadataPath } from '../../electron/ipc/fileGuards'
import { searchLocalWorkspaceFiles } from '../../electron/services/localFileSearch'
import { checkProtectedPath } from '../../electron/services/protectedPaths'
import { formatWithWorkspaceOxfmt } from '../../electron/services/workspaceFormatter'
import { grepLocalWorkspace } from '../../electron/services/workspaceGrep'
import {
  moveWorkspaceEntryNoReplace,
  readWorkspaceBytes,
  readWorkspaceFile,
  resolveWorkspacePath,
  workspaceRelPath,
  writeWorkspaceBytes,
  writeWorkspaceFile,
} from '../../electron/services/workspacePath'
import { resolveAuthorizedCwd, type AuthorizedCwdDeps } from './authorizedCwd'
import { isPathInside } from '../hostConfig'
import {
  assertDirTreeSafe,
  assertPathUnprotected,
  assertRemoteReadAllowed,
  isPiConfigDirPath,
  listWorkspaceDirectory,
  lstatExists,
} from './fileHelpers'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

export interface FileRpcDeps extends AuthorizedCwdDeps {
  readonly onFileTreeChanged?: (cwd: string) => void
  readonly onGitStatusChanged?: (cwd: string, status: unknown) => void
}

const FILE_WRITE_MAX_BODY_BYTES = 2 * 1024 * 1024
const FILE_READ_LIMIT = 500_000

const cwdOnlySchema = z.object({ cwd: z.string().min(1) }).strict()
const readSchema = readFileRequestSchema.extend({ cwd: z.string().min(1) }).strict()
const writeSchema = writeFileRequestSchema.extend({ cwd: z.string().min(1) }).strict()
const renameSchema = renameFileRequestSchema.extend({ cwd: z.string().min(1) }).strict()
const copySchema = copyFileRequestSchema.extend({ cwd: z.string().min(1) }).strict()
const formatSchema = formatFileRequestSchema.extend({ cwd: z.string().min(1) }).strict()
const deleteSchema = deleteFileRequestSchema.extend({ cwd: z.string().min(1) }).strict()
const listDirSchema = listDirectoryRequestSchema.extend({ cwd: z.string().min(1) }).strict()
const protectionSchema = z.object({ cwd: z.string().min(1), path: z.string().min(1) }).strict()

function resolveContained(cwd: string, relPath: string, action: string): string {
  try {
    return resolveWorkspacePath(cwd, relPath, action)
  } catch (err) {
    throw new RpcError(403, 'forbidden_path', err instanceof Error ? err.message : 'Forbidden path')
  }
}

async function emitAfterFileMutation(deps: FileRpcDeps, cwd: string): Promise<void> {
  deps.onFileTreeChanged?.(cwd)
  if (!deps.onGitStatusChanged) return
  try {
    deps.onGitStatusChanged(cwd, await getGitStatus(cwd))
  } catch {
    // Non-git workspaces and status errors are non-fatal after file writes.
  }
}

export function buildFileRpcMethods(deps: FileRpcDeps): ReadonlyArray<[string, RpcMethodSpec]> {
  const read = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'read', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })
  const mutate = <T extends z.ZodTypeAny>(
    schema: T,
    handler: RpcMethodSpec<T>['handler'],
    maxBodyBytes = DEFAULT_RPC_MAX_BODY_BYTES
  ) => defineRpcMethod({ access: 'mutate', maxBodyBytes, schema, handler })

  return [
    [
      'files.read',
      read(readSchema, async ({ cwd: rawCwd, path: relPath }): Promise<FileContent | null> => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        let full: string
        try {
          full = resolveWorkspacePath(cwd, relPath, 'read')
        } catch {
          return null
        }
        assertRemoteReadAllowed(full, cwd)
        try {
          const raw = readWorkspaceFile(full, cwd)
          const size = Buffer.byteLength(raw, 'utf-8')
          if (size > FILE_READ_LIMIT) {
            return {
              content: `${raw.slice(0, FILE_READ_LIMIT)}\n… [file truncated]`,
              size,
              truncated: true,
            }
          }
          return { content: raw, size, truncated: false }
        } catch {
          return null
        }
      }),
    ],
    [
      'files.tree',
      read(cwdOnlySchema, async ({ cwd: rawCwd }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        const tree = getFileTree(cwd)
        const status = await getGitStatus(cwd).catch(() => null)
        if (!status) return fileTreeResultSchema.parse(tree)
        const statusMap = new Map<string, string>()
        for (const file of status.files) statusMap.set(file.path, file.status)
        return fileTreeResultSchema.parse(enrichTree(tree, statusMap))
      }),
    ],
    [
      'files.listDir',
      read(listDirSchema, async ({ cwd: rawCwd, path: relPath }): Promise<ListDirectoryResult> => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        return listWorkspaceDirectory(cwd, relPath)
      }),
    ],
    [
      'files.checkProtection',
      read(protectionSchema, async ({ cwd: rawCwd, path: rawPath }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        const resolved = path.resolve(cwd, rawPath)
        const v = checkProtectedPath(resolved, cwd)
        if (!v) return { protected: false, level: null, rule: null, reason: null }
        return { protected: true, level: v.level, rule: v.rule, reason: v.reason }
      }),
    ],
    [
      'files.write',
      mutate(
        writeSchema,
        async ({ cwd: rawCwd, path: relPath, content }) => {
          const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
          const full = resolveContained(cwd, relPath, 'write')
          assertPathUnprotected(full, cwd, 'write')
          writeWorkspaceFile(full, content, cwd)
          await emitAfterFileMutation(deps, cwd)
          return { ok: true }
        },
        FILE_WRITE_MAX_BODY_BYTES
      ),
    ],
    [
      'files.rename',
      mutate(renameSchema, async ({ cwd: rawCwd, path: relPath, newName }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        if (
          newName.includes('/') ||
          newName.includes('\\') ||
          newName.includes('\0') ||
          newName === '.' ||
          newName === '..'
        ) {
          throw new RpcError(400, 'invalid_name', `Invalid name: ${newName}`)
        }
        const full = resolveContained(cwd, relPath, 'rename')
        const targetRel = path.relative(cwd, path.join(path.dirname(full), newName))
        const target = resolveContained(cwd, targetRel, 'rename')
        if (
          isGitMetadataPath(relPath) ||
          isGitMetadataPath(targetRel) ||
          isPiConfigDirPath(relPath) ||
          isPiConfigDirPath(targetRel)
        ) {
          throw new RpcError(403, 'protected_path', 'Refusing to rename protected metadata')
        }
        assertPathUnprotected(full, cwd, 'rename')
        assertPathUnprotected(target, cwd, 'rename')
        if (lstatExists(full) && fs.lstatSync(full).isDirectory()) {
          assertDirTreeSafe(full, cwd, 'rename')
        }
        if (lstatExists(target)) throw new RpcError(409, 'exists', `Target already exists`)
        moveWorkspaceEntryNoReplace(full, target)
        await emitAfterFileMutation(deps, cwd)
        return workspaceRelPath(cwd, target)
      }),
    ],
    [
      'files.copy',
      mutate(copySchema, async ({ cwd: rawCwd, path: relPath, target: relTarget }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        const src = resolveContained(cwd, relPath, 'copy')
        let dest: string
        if (relTarget) {
          dest = resolveContained(cwd, relTarget, 'copy')
        } else {
          const ext = path.extname(src)
          const base = src.slice(0, src.length - ext.length)
          dest = `${base}-copy${ext}`
          for (let n = 1; lstatExists(dest); n += 1) dest = `${base}-copy${n}${ext}`
          dest = resolveContained(cwd, path.relative(cwd, dest), 'copy')
        }
        const destRel = path.relative(cwd, dest)
        if (
          isGitMetadataPath(relPath) ||
          isGitMetadataPath(destRel) ||
          isPiConfigDirPath(relPath) ||
          isPiConfigDirPath(destRel)
        ) {
          throw new RpcError(403, 'protected_path', 'Refusing to copy protected metadata')
        }
        assertPathUnprotected(src, cwd, 'copy')
        assertPathUnprotected(dest, cwd, 'copy')
        if (dest === src || isPathInside(src, dest)) {
          throw new RpcError(400, 'invalid_target', 'Cannot copy a directory into itself')
        }
        if (lstatExists(dest)) throw new RpcError(409, 'exists', 'Target already exists')
        const stat = fs.lstatSync(src)
        if (stat.isDirectory()) {
          assertDirTreeSafe(src, cwd, 'copy')
          fs.cpSync(src, dest, {
            recursive: true,
            dereference: false,
            errorOnExist: true,
            force: false,
          })
        } else {
          writeWorkspaceBytes(dest, readWorkspaceBytes(src, cwd), cwd, { exclusive: true })
        }
        await emitAfterFileMutation(deps, cwd)
        return workspaceRelPath(cwd, dest)
      }),
    ],
    [
      'files.format',
      mutate(formatSchema, async ({ cwd: rawCwd, path: relPath }) => {
        const { cwd, trusted } = await resolveAuthorizedCwd(deps, rawCwd)
        if (!trusted) {
          throw new RpcError(403, 'workspace_untrusted', 'Workspace must be trusted to run oxfmt')
        }
        const full = resolveContained(cwd, relPath, 'format')
        assertPathUnprotected(full, cwd, 'format')
        const formatted = formatWithWorkspaceOxfmt(cwd, full, readWorkspaceFile(full, cwd))
        writeWorkspaceFile(full, formatted, cwd)
        return formatted
      }),
    ],
    [
      'files.delete',
      mutate(deleteSchema, () => {
        throw new RpcError(403, 'local_only', 'File deletion requires the desktop Trash dialog')
      }),
    ],
    [
      'search.files',
      read(fffFileSearchRequestSchema, async ({ cwd: rawCwd, query, pageSize }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        return searchLocalWorkspaceFiles(cwd, query, pageSize)
      }),
    ],
    [
      'search.grep',
      read(
        fffGrepRequestSchema,
        async ({ cwd: rawCwd, query, mode, smartCase, maxMatchesPerFile, timeBudgetMs }) => {
          const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
          return grepLocalWorkspace(cwd, query, {
            mode,
            smartCase,
            maxMatchesPerFile,
            timeBudgetMs,
          })
        }
      ),
    ],
  ]
}
