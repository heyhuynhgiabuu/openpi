import {
  McpClient,
  StdioTransport,
  StreamableHttpTransport,
  isMcpInputSchemaDeclarable,
  normalizeMcpInputSchema,
  toLlmContent,
  type McpTransport,
  type StdioTransportOptions,
} from '@earendil-works/pi-mcp'
import { unsafe } from '@earendil-works/pi-schema'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import type { Extension, ToolRegistration } from '@earendil-works/pi-durable'
import { mcpToolName, type DurableMcpServer } from './mcpConfig'

/**
 * MCP parity for the durable runtime (stdio + Streamable HTTP).
 *
 * Each configured server's tools are registered as pi-durable tools with `mcp__<server>__<tool>`.
 * `direct` tools are offered immediately (`deferred: false`); `deferred` and `codemode` tools are
 * registered `deferred: true` so `tool_search` and `codemode` can discover and invoke them.
 */

interface ServerTool {
  serverName: string
  exposedName: string
  description: string
  inputSchema: Record<string, unknown>
}

interface ServerSession {
  client: McpClient
  tools: ServerTool[]
  timeoutMs: number
  deferred: boolean
}

function createTransport(server: DurableMcpServer, cwd: string | undefined): McpTransport {
  if (server.transport === 'http') {
    return new StreamableHttpTransport({
      url: server.url,
      headers: server.headers,
    })
  }
  const transportOptions: StdioTransportOptions = {
    command: server.command,
    args: server.args,
    env: server.env,
    inheritEnv: true,
    stderr: 'pipe',
  }
  const resolvedCwd = server.cwd ?? cwd
  if (resolvedCwd !== undefined) transportOptions.cwd = resolvedCwd
  return new StdioTransport(transportOptions)
}

async function connectServer(
  server: DurableMcpServer,
  cwd: string | undefined
): Promise<ServerSession> {
  const transport = createTransport(server, cwd)
  const clientOptions: ConstructorParameters<typeof McpClient>[0] = {
    name: 'openpi',
    version: '1.0.0',
  }
  if (server.protocol !== undefined) clientOptions.protocol = server.protocol
  const client = new McpClient(clientOptions)
  await client.connect(transport)
  try {
    const listed = await client.listTools()
    const tools: ServerTool[] = listed.map((tool) => ({
      serverName: tool.name,
      exposedName: mcpToolName(server.name, tool.name),
      description: tool.description ?? `${server.name} MCP tool: ${tool.name}`,
      inputSchema: normalizeMcpInputSchema(tool.inputSchema),
    }))
    return {
      client,
      tools,
      timeoutMs: server.timeoutMs,
      deferred: server.exposure !== 'direct',
    }
  } catch (error) {
    // `connect` may have spawned a child process not yet tracked by caller; close it here.
    await client.close().catch(() => undefined)
    throw error
  }
}

/**
 * Build the MCP extension for the given servers, or `undefined` when none are enabled.
 * `close()` must be called when the runtime shuts down.
 */
export async function loadMcpExtension(
  servers: readonly DurableMcpServer[],
  cwd: string | undefined
): Promise<{
  extension?: Extension<ToolRegistration>
  close: () => Promise<void>
  errors: string[]
}> {
  const enabled = servers.filter((server) => server.enabled && server.exposure !== 'hidden')
  if (enabled.length === 0) return { close: async () => {}, errors: [] }

  const sessions: ServerSession[] = []
  const errors: string[] = []
  const tools: ToolRegistration[] = []

  for (const server of enabled) {
    let session: ServerSession
    try {
      session = await connectServer(server, cwd)
    } catch (error) {
      errors.push(`${server.name}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    sessions.push(session)
    for (const tool of session.tools) {
      const { serverName, exposedName, description, inputSchema } = tool
      const baseToolDef = {
        name: exposedName,
        description,
        parameters: unsafe<Record<string, unknown>>(inputSchema),
        execute: async (
          args: Record<string, unknown>,
          api: Parameters<Parameters<typeof defineTool>[0]['execute']>[1]
        ) => {
          const result = await session.client.callTool(serverName, args, {
            timeoutMs: session.timeoutMs,
          })
          const output = toLlmContent(result)
          if (result.isError) {
            api.diagnostic({
              severity: 'error',
              message: `MCP error from ${server.name}/${serverName}`,
            })
            return { output, isError: true }
          }
          return { output }
        },
      }
      const declarable = isMcpInputSchemaDeclarable(inputSchema)
      if (!declarable) {
        errors.push(
          `${server.name}/${serverName}: input schema has provider-incompatible property names; restricted to codemode`
        )
        // Restrict to tool callers (codemode) without `deferred: true` so `tool_search` cannot
        // promote the undeclarable schema into direct LLM tool declarations.
        tools.push(defineTool({ ...baseToolDef, callers: ['tools'] }))
      } else {
        tools.push(
          session.deferred
            ? defineTool({ ...baseToolDef, deferred: true })
            : defineTool(baseToolDef)
        )
      }
    }
  }

  const close = async (): Promise<void> => {
    await Promise.allSettled(sessions.map((session) => session.client.close()))
  }

  if (tools.length === 0) {
    return { close, errors }
  }

  return {
    extension: defineExtension({ name: 'openpi.mcp', tools }),
    close,
    errors,
  }
}
