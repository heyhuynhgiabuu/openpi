import type { Context } from '@earendil-works/chord/context'
import { defineExtension, defineTool, type DocumentReader } from '@earendil-works/pi-durable'
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
  type ReadToolOptions,
} from '@earendil-works/pi-durable/tools'
import { createUnifiedDiff } from '../../services/agentReviewDiff'
import { scrubLocalBashEnv } from '../../services/envScrub'
import {
  DEFAULT_BASH_TIMEOUT_SEC,
  formatBashTimeoutHint,
  formatServerLikeBlockError,
  quietSshEnv,
  serverLike,
} from './bashGuards'

export { scrubLocalBashEnv }

const TIMED_OUT_RE = /^Command timed out/i
const MAX_WRITE_DIFF_BYTES = 512 * 1024

function countLines(text: string): number {
  if (text.length === 0) return 0
  const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text
  return trimmed.length === 0 ? 1 : trimmed.split('\n').length
}

export interface OpenPiCodingToolsOptions extends ReadToolOptions {
  /** Remote SSH executions inherit the remote daemon's own login env rather than Electron's `process.env`. */
  isRemoteConversation?: (
    conversationId: number,
    read: DocumentReader,
    context: Context
  ) => Promise<boolean>
  /** Default timeout in seconds when the model omits `timeout` (defaults to 300s). */
  defaultBashTimeoutSec?: number
}

/**
 * OpenPi's `coding-tools` extension: preserves exact extension name `'coding-tools'` and tool
 * order `[read, write, edit, bash]`, while scrubbing sensitive/Electron host env vars, applying
 * non-interactive SSH defaults, failing fast on foreground servers, and enforcing a default timeout.
 */
export function createOpenPiCodingTools(options: OpenPiCodingToolsOptions = {}) {
  const defaultTimeout = options.defaultBashTimeoutSec ?? DEFAULT_BASH_TIMEOUT_SEC
  const baseBash = createBashTool({
    prepare: async (execution, api, context) => {
      const isRemote =
        (await options.isRemoteConversation?.(Number(api.conversationId), api, context)) ?? false
      if (isRemote) return
      execution.inheritEnv = false
      execution.env = {
        ...scrubLocalBashEnv(process.env),
        ...quietSshEnv(execution.cwd, process.env),
        ...execution.env,
      }
    },
  })

  const bashTool = defineTool({
    ...baseBash,
    description: `${baseBash.description} Defaults to a ${defaultTimeout}s timeout when omitted.`,
    async execute(args, api, context) {
      const explicit = args.timeout !== undefined
      const timeout = args.timeout ?? defaultTimeout
      if (!(explicit && timeout <= 60)) {
        const suspect = serverLike(args.command)
        if (suspect) {
          throw new Error(formatServerLikeBlockError(suspect))
        }
      }
      try {
        return await baseBash.execute({ ...args, timeout }, api, context)
      } catch (error) {
        if (
          error instanceof Error &&
          TIMED_OUT_RE.test(error.message) &&
          !context.abortSignal?.aborted
        ) {
          throw new Error(formatBashTimeoutHint(timeout, explicit))
        }
        throw error
      }
    },
  })

  const baseWrite = createWriteTool()
  const writeTool = defineTool({
    ...baseWrite,
    async execute(args, api, context) {
      let existed = false
      let priorContent: string | null = null
      const env = api.env
      if (env) {
        const cleanPath = args.path.startsWith('@') ? args.path.slice(1) : args.path
        const abs = await env.absolutePath(cleanPath, context)
        if (abs.ok) {
          const info = await env.fileInfo(abs.value, context)
          if (info.ok && (info.value.kind === 'file' || info.value.kind === 'symlink')) {
            existed = true
            if (info.value.size <= MAX_WRITE_DIFF_BYTES) {
              const prev = await env.readTextFile(abs.value, context)
              if (prev.ok) priorContent = prev.value
            }
          }
        }
      }
      const result = await baseWrite.execute(args, api, context)
      if ('kind' in result && result.kind !== undefined) return result
      const details: { created: boolean; added?: number; removed?: number } = { created: !existed }
      if (!existed) {
        details.added = countLines(args.content)
        details.removed = 0
      } else if (priorContent !== null) {
        const diff = createUnifiedDiff(args.path, priorContent, args.content)
        if (!diff.truncated) {
          details.added = diff.added
          details.removed = diff.removed
        }
      }
      return {
        ...result,
        details,
      }
    },
  })

  return defineExtension({
    name: 'coding-tools',
    tools: [createReadTool(options), writeTool, createEditTool(), bashTool],
  })
}
