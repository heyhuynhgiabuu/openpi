import type { Context } from '@earendil-works/chord/context'
import { defineExtension, type DocumentReader } from '@earendil-works/pi-durable'
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
  type ReadToolOptions,
} from '@earendil-works/pi-durable/tools'

const SENSITIVE_ENV_KEY_RE =
  /(?:^|_)(?:API_?KEY|SECRET|TOKEN|AUTH_?TOKEN|AUTH_?KEY|PASSWORD|PASSWD|PASSPHRASE|PRIVATE_KEY|ACCESS_KEY|CREDENTIALS?|CONNECTION_STRING|JWT|BEARER)(?:$|_)/i
const INTERNAL_OPENPI_ENV_RE = /^OPENPI_/i

/**
 * Strip sensitive credential/token environment variables from local `bash` child processes
 * while preserving normal shell/toolchain variables (`PATH`, `HOME`, `SSH_AUTH_SOCK`, etc.).
 */
export function scrubLocalBashEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const scrubbed: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (INTERNAL_OPENPI_ENV_RE.test(key)) continue
    if (SENSITIVE_ENV_KEY_RE.test(key)) continue
    scrubbed[key] = value
  }
  return scrubbed
}

export interface OpenPiCodingToolsOptions extends ReadToolOptions {
  /** Remote SSH executions inherit the remote daemon's own login env rather than Electron's `process.env`. */
  isRemoteConversation?: (
    conversationId: number,
    read: DocumentReader,
    context: Context
  ) => Promise<boolean>
}

/**
 * OpenPi's `coding-tools` extension: preserves exact extension name `'coding-tools'` and tool
 * order `[read, write, edit, bash]`, while scrubbing sensitive Electron host env vars on local bash.
 */
export function createOpenPiCodingTools(options: OpenPiCodingToolsOptions = {}) {
  return defineExtension({
    name: 'coding-tools',
    tools: [
      createReadTool(options),
      createWriteTool(),
      createEditTool(),
      createBashTool({
        prepare: async (execution, api, context) => {
          const isRemote =
            (await options.isRemoteConversation?.(Number(api.conversationId), api, context)) ??
            false
          if (isRemote) return
          execution.inheritEnv = false
          execution.env = { ...scrubLocalBashEnv(process.env), ...execution.env }
        },
      }),
    ],
  })
}
