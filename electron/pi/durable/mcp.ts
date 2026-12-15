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
import type {
  Extension,
  Registry,
  ToolNamespace,
  ToolRegistration,
} from '@earendil-works/pi-durable'
import { scrubLocalBashEnv } from '../../services/envScrub'
import { mcpExtensionName, mcpNamespace, mcpToolName, type DurableMcpServer } from './mcpConfig'

interface ServerTool {
  serverName: string
  exposedName: string
  description: string
  inputSchema: Record<string, unknown>
}

interface ServerSession {
  server: DurableMcpServer
  client: McpClient
  tools: ServerTool[]
  timeoutMs: number
  deferred: boolean
}

export interface McpServerBridgeHandle {
  /** Resolves once every initial server connection attempt has settled. */
  ready: Promise<void>
  /** Disconnects all connected AND in-flight MCP clients and uninstalls their extensions. */
  close: () => Promise<void>
  /** Names of extensions installed by this handle (for per-conversation scoping). */
  extensionNames: readonly string[]
  errors: string[]
}

const CLOSE_WAIT_CAP_MS = 3_000

function createTransport(server: DurableMcpServer, cwd: string | undefined): McpTransport {
  if (server.transport === 'http') {
    return new StreamableHttpTransport({ url: server.url, headers: server.headers })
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

async function connectServer(
  server: DurableMcpServer,
  cwd: string | undefined,
  onClientCreated?: (client: McpClient) => void
): Promise<ServerSession> {
  const clientOptions: ConstructorParameters<typeof McpClient>[0] = {
    name: 'openpi',
    version: '1.0.0',
  }
  if (server.protocol !== undefined) clientOptions.protocol = server.protocol
  const client = new McpClient(clientOptions)
  onClientCreated?.(client)
  await client.connect(createTransport(server, cwd))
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

function namespaceFor(server: DurableMcpServer, pending?: boolean): ToolNamespace {
  const ns: ToolNamespace = {
    name: mcpNamespace(server.name),
    description: `MCP server: ${server.name}`,
  }
  return pending === undefined ? ns : { ...ns, pending }
}

function buildToolsForSession(
  session: ServerSession,
  onWarning: (message: string) => void,
  guardExecution?: () => string | null
): ToolRegistration[] {
  const ns = namespaceFor(session.server)
  const tools: ToolRegistration[] = []
  for (const tool of session.tools) {
    const { serverName, exposedName, description, inputSchema } = tool
    const baseToolDef = {
      name: exposedName,
      description,
      namespace: ns,
      parameters: unsafe<Record<string, unknown>>(inputSchema),
      execute: async (
        args: Record<string, unknown>,
        api: Parameters<Parameters<typeof defineTool>[0]['execute']>[1]
      ) => {
        const blocked = guardExecution?.()
        if (blocked) return { output: [{ type: 'text' as const, text: blocked }], isError: true }
        const result = await session.client.callTool(serverName, args, {
          timeoutMs: session.timeoutMs,
        })
        const output = toLlmContent(result)
        if (result.isError) {
          api.diagnostic({
            severity: 'error',
            message: `MCP error from ${session.server.name}/${serverName}`,
          })
          return { output, isError: true }
        }
        return { output }
      },
    }
    if (!isMcpInputSchemaDeclarable(inputSchema)) {
      onWarning(
        `${session.server.name}/${serverName}: input schema has provider-incompatible property names; restricted to codemode`
      )
      tools.push(defineTool({ ...baseToolDef, callers: ['tools'] }))
    } else {
      tools.push(
        session.deferred ? defineTool({ ...baseToolDef, deferred: true }) : defineTool(baseToolDef)
      )
    }
  }
  return tools
}

/**
 * Non-blocking per-server MCP registration: installs each enabled server immediately with its
 * own `ToolNamespace` marked `pending: true`, connects servers concurrently, and tracks every
 * in-flight `McpClient` so `close()` never hangs or leaks subprocesses.
 */
export function startMcpServers(
  registry: Registry,
  servers: readonly DurableMcpServer[],
  cwd: string | undefined,
  onWarning?: (message: string) => void,
  scopeTag?: string,
  guardExecution?: () => string | null
): McpServerBridgeHandle {
  const enabled = servers.filter((server) => server.enabled && server.exposure !== 'hidden')
  const errors: string[] = []
  if (enabled.length === 0) {
    return { ready: Promise.resolve(), close: async () => {}, extensionNames: [], errors }
  }

  let closed = false
  let closePromise: Promise<void> | null = null
  const clients = new Set<McpClient>()
  const installed = new Map<string, Extension<ToolRegistration>>()
  const recordWarning = (message: string): void => {
    errors.push(message)
    onWarning?.(message)
  }

  const installExt = (ext: Extension<ToolRegistration>): void => {
    if (closed) return
    installed.set(ext.name, ext)
    registry.install(ext)
  }

  for (const server of enabled) {
    installExt(
      defineExtension({
        name: mcpExtensionName(server.name, scopeTag),
        namespaces: [namespaceFor(server, true)],
      })
    )
  }
  const extensionNames = [...installed.keys()]

  const tasks = enabled.map(async (server) => {
    const extName = mcpExtensionName(server.name, scopeTag)
    try {
      const session = await connectServer(server, cwd, (client) => {
        clients.add(client)
        if (closed) void client.close().catch(() => undefined)
      })
      if (closed) {
        await session.client.close().catch(() => undefined)
        return
      }
      const tools = buildToolsForSession(session, recordWarning, guardExecution)
      installExt(
        defineExtension({
          name: extName,
          namespace: namespaceFor(server, false),
          tools,
        })
      )
    } catch (error) {
      if (!closed) {
        recordWarning(`${server.name}: ${error instanceof Error ? error.message : String(error)}`)
        installExt(
          defineExtension({
            name: extName,
            namespaces: [namespaceFor(server, false)],
          })
        )
      }
    }
  })

  const ready = Promise.allSettled(tasks).then(() => undefined)

  const close = (): Promise<void> => {
    if (closePromise) return closePromise
    closed = true
    closePromise = (async () => {
      for (const ext of installed.values()) registry.uninstall(ext)
      installed.clear()
      await Promise.allSettled([...clients].map((client) => client.close()))
      await Promise.race([
        ready,
        new Promise<void>((resolve) => setTimeout(resolve, CLOSE_WAIT_CAP_MS)),
      ])
      await Promise.allSettled([...clients].map((client) => client.close()))
      clients.clear()
    })()
    return closePromise
  }

  return { ready, close, extensionNames, errors }
}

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
  const namespaces: ToolNamespace[] = []
  const results = await Promise.all(
    enabled.map(async (server) => {
      try {
        return { ok: true as const, session: await connectServer(server, cwd) }
      } catch (error) {
        return {
          ok: false as const,
          error: `${server.name}: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
    })
  )
  for (const result of results) {
    if (!result.ok) {
      errors.push(result.error)
      continue
    }
    sessions.push(result.session)
    namespaces.push(namespaceFor(result.session.server, false))
    tools.push(...buildToolsForSession(result.session, (msg) => errors.push(msg)))
  }
  const close = async (): Promise<void> => {
    await Promise.allSettled(sessions.map((session) => session.client.close()))
  }
  return tools.length === 0
    ? { close, errors }
    : { extension: defineExtension({ name: 'openpi.mcp', namespaces, tools }), close, errors }
}
