import { z } from 'zod'
import {
  fffFileResultSchema,
  fffGrepMatchSchema,
  fileContentSchema,
  listDirectoryResultSchema,
  pathProtectionResultSchema,
  type FffFileResult,
  type FffGrepMatch,
  type FileContent,
  type ListDirectoryResult,
  type PathProtectionResult,
} from '../ipc'
import type { WebTabState } from './webOpenPiState'

const deleteResultSchema = z.object({ trashed: z.boolean() })

const UNPROTECTED: PathProtectionResult = {
  protected: false,
  level: null,
  rule: null,
  reason: null,
}

function requireCwd(cwd: string | undefined, state: WebTabState): string {
  const effective = cwd ?? state.activeCwd
  if (!effective) throw new Error('No active workspace selected')
  return effective
}

export function createWebFileMethods(state: WebTabState) {
  const { client } = state

  return {
    readFile: async (relPath: string, cwd?: string): Promise<FileContent | null> => {
      const effectiveCwd = cwd ?? state.activeCwd
      if (!effectiveCwd) return null
      return client.rpc(
        'files.read',
        { cwd: effectiveCwd, path: relPath },
        fileContentSchema.nullable()
      )
    },

    writeFile: async (relPath: string, content: string, cwd?: string): Promise<void> => {
      await client.rpc('files.write', {
        cwd: requireCwd(cwd, state),
        path: relPath,
        content,
      })
    },

    renameFile: (relPath: string, newName: string, cwd?: string): Promise<string> =>
      client.rpc(
        'files.rename',
        { cwd: requireCwd(cwd, state), path: relPath, newName },
        z.string()
      ),

    copyFile: (relPath: string, target?: string, cwd?: string): Promise<string> => {
      const params: Record<string, unknown> = {
        cwd: requireCwd(cwd, state),
        path: relPath,
      }
      if (target !== undefined) params.target = target
      return client.rpc('files.copy', params, z.string())
    },

    formatFile: (relPath: string, cwd?: string): Promise<string> =>
      client.rpc('files.format', { cwd: requireCwd(cwd, state), path: relPath }, z.string()),

    deleteFile: (relPath: string, cwd?: string): Promise<{ trashed: boolean }> =>
      client.rpc(
        'files.delete',
        { cwd: requireCwd(cwd, state), path: relPath },
        deleteResultSchema
      ),

    listDirectory: async (relPath: string): Promise<ListDirectoryResult> => {
      if (!state.activeCwd) return []
      return client.rpc(
        'files.listDir',
        { cwd: state.activeCwd, path: relPath },
        listDirectoryResultSchema
      )
    },

    checkPathProtection: async (
      targetPath: string,
      workspacePath?: string | null
    ): Promise<PathProtectionResult> => {
      const effectiveCwd = workspacePath ?? state.activeCwd
      if (!effectiveCwd) return UNPROTECTED
      return client.rpc(
        'files.checkProtection',
        { cwd: effectiveCwd, path: targetPath },
        pathProtectionResultSchema
      )
    },

    fff: {
      fileSearch: (
        query: string,
        pageSize: number | undefined,
        cwd: string
      ): Promise<FffFileResult[]> => {
        const params: Record<string, unknown> = { cwd, query }
        if (pageSize !== undefined) params.pageSize = pageSize
        return client.rpc('search.files', params, z.array(fffFileResultSchema))
      },

      grep: (
        query: string,
        opts?: {
          mode?: 'plain' | 'regex' | 'fuzzy'
          smartCase?: boolean
          maxMatchesPerFile?: number
          timeBudgetMs?: number
          cwd: string
        }
      ): Promise<FffGrepMatch[]> => {
        const effectiveCwd = opts?.cwd ?? state.activeCwd
        if (!effectiveCwd) return Promise.resolve([])
        const params: Record<string, unknown> = { cwd: effectiveCwd, query }
        if (opts?.mode !== undefined) params.mode = opts.mode
        if (opts?.smartCase !== undefined) params.smartCase = opts.smartCase
        if (opts?.maxMatchesPerFile !== undefined) params.maxMatchesPerFile = opts.maxMatchesPerFile
        if (opts?.timeBudgetMs !== undefined) params.timeBudgetMs = opts.timeBudgetMs
        return client.rpc('search.grep', params, z.array(fffGrepMatchSchema))
      },
    },
  }
}
