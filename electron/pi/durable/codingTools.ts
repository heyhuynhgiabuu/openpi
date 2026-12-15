import type { Context } from '@earendil-works/chord/context'
import { defineExtension, defineTool, type DocumentReader } from '@earendil-works/pi-durable'
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
  type ReadToolOptions,
} from '@earendil-works/pi-durable/tools'
import { scrubLocalBashEnv } from '../../services/envScrub'
import {
  DEFAULT_BASH_TIMEOUT_SEC,
  formatBashTimeoutHint,
  quietSshEnv,
  serverLike,
} from './bashGuards'

export { scrubLocalBashEnv }

const TIMED_OUT_RE = /^Command timed out/i

export interface OpenPiCodingToolsOptions extends ReadToolOptions {
  /** Remote SSH executions inherit the remote daemon's own login env rather than Electron's `process.env`. */
  isRemoteConversation?: (
    conversationId: number,
    read: DocumentReader,
    context: Context
  ) => Promise<boolean>
  /** Default timeout in seconds when the model omits `timeout` (defaults to 900s). */
  defaultBashTimeoutSec?: number
}

/**
 * OpenPi's `coding-tools` extension: preserves exact extension name `'coding-tools'` and tool
 * order `[read, write, edit, bash]`, while scrubbing sensitive/Electron host env vars, applying
 * non-interactive SSH defaults, warning on foreground servers, and enforcing a default timeout.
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
          api.diagnostic({
            severity: 'warn',
            message: `\`${suspect}\` looks like a long-running server or watcher; prefer running servers in the terminal or bounding them with a short timeout.`,
          })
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

  return defineExtension({
    name: 'coding-tools',
    tools: [createReadTool(options), createWriteTool(), createEditTool(), bashTool],
  })
}
