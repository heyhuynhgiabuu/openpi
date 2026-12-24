import {
  McpClient,
  StdioTransport,
  StreamableHttpTransport,
  normalizeMcpInputSchema,
  type McpTransport,
  type StdioTransportOptions,
  type StreamableHttpTransportOptions,
} from '@earendil-works/pi-mcp'
import type { McpAuthProvider } from '@earendil-works/pi-mcp/oauth'
import { wrapStdioMcpCommand } from '../../services/mcpSandbox'
import { mcpToolName, type DurableHttpMcpServer, type DurableMcpServer } from './mcpConfig'

/**
 * Transport & connection helpers for durable MCP servers (zero `electron` imports).
 */

export interface DurableMcpOAuthHooks {
  createAuthProvider(server: DurableHttpMcpServer): McpAuthProvider | undefined
  releaseAuthProvider?(provider: McpAuthProvider): void
  onServerConnected?(serverUrl: string): void
  onAuthRequired?(serverUrl: string): void
}

export interface ServerTool {
  serverName: string
  exposedName: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface ServerSession {
  server: DurableMcpServer
  client: McpClient
  tools: ServerTool[]
  timeoutMs: number
  deferred: boolean
}

function createTransport(
  server: DurableMcpServer,
  cwd: string | undefined,
  authProvider?: McpAuthProvider
): McpTransport {
  if (server.transport === 'http') {
    const opts: StreamableHttpTransportOptions = {
      url: server.url,
      headers: server.headers,
    }
    if (authProvider) opts.authProvider = authProvider
    return new StreamableHttpTransport(opts)
  }
  const resolvedCwd = server.cwd ?? cwd
  const wrapped = wrapStdioMcpCommand({
    name: server.name,
    command: server.command,
    args: server.args,
    cwd: resolvedCwd,
    processEnv: process.env,
    serverEnv: server.env,
    sandboxEnabled: server.sandbox !== false,
  })
  const opts: StdioTransportOptions = {
    command: wrapped.command,
    args: wrapped.args,
    env: wrapped.env,
    inheritEnv: false,
    stderr: 'pipe',
  }
  const effectiveCwd = wrapped.cwd ?? resolvedCwd
  if (effectiveCwd !== undefined) opts.cwd = effectiveCwd
  return new StdioTransport(opts)
}

export async function connectMcpServer(
  server: DurableMcpServer,
  cwd: string | undefined,
  options?: {
    onClientCreated?: (client: McpClient) => void
    onAuthProviderCreated?: (provider: McpAuthProvider) => void
    mcpOAuth?: DurableMcpOAuthHooks
  }
): Promise<ServerSession> {
  const clientOptions: ConstructorParameters<typeof McpClient>[0] = {
    name: 'openpi',
    version: '1.0.0',
  }
  if (server.protocol !== undefined) clientOptions.protocol = server.protocol
  const client = new McpClient(clientOptions)
  options?.onClientCreated?.(client)
  const authProvider =
    server.transport === 'http' ? options?.mcpOAuth?.createAuthProvider(server) : undefined
  if (authProvider) options?.onAuthProviderCreated?.(authProvider)

  await client.connect(createTransport(server, cwd, authProvider))
  try {
    const listed = await client.listTools()
    const tools: ServerTool[] = listed.map((tool) => ({
      serverName: tool.name,
      exposedName: mcpToolName(server.name, tool.name),
      description: tool.description ?? `${server.name} MCP tool: ${tool.name}`,
      inputSchema: normalizeMcpInputSchema(tool.inputSchema),
    }))
    return {
      server,
      client,
      tools,
      timeoutMs: server.timeoutMs,
      deferred: server.exposure !== 'direct',
    }
  } catch (error) {
    await client.close().catch(() => undefined)
    throw error
  }
}
