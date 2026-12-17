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
import { scrubLocalBashEnv } from '../../services/envScrub'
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
  const opts: StdioTransportOptions = {
    command: server.command,
    args: server.args,
    env: { ...scrubLocalBashEnv(process.env), ...server.env },
    inheritEnv: false,
    stderr: 'pipe',
  }
  const resolvedCwd = server.cwd ?? cwd
  if (resolvedCwd !== undefined) opts.cwd = resolvedCwd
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
