import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  mcpExtensionName,
  mcpNamespace,
  mcpToolName,
  sanitizeMcpSegment,
  uniqueServerSegment,
} from '../../services/mcpNaming'
export { mcpExtensionName, mcpNamespace, mcpToolName, sanitizeMcpSegment, uniqueServerSegment }
import {
  isMcpServerOverride,
  validateMcpServerConfig,
  type McpOAuthConfig,
  type McpProtocolMode,
} from '@earendil-works/pi-mcp'
import { bool, compile, obj, oneOf, opt, unknown } from '@earendil-works/pi-schema'

/**
 * `.mcp.json` configuration for the durable runtime.
 *
 * Uses `@earendil-works/pi-mcp`'s `validateMcpServerConfig` and `@earendil-works/pi-schema`
 * to validate both `stdio` and Streamable `http` servers plus trusted project overrides.
 * Untrusted workspaces never read `<cwd>/.pi/mcp.json`.
 */

const rawExposureSchema = oneOf(['codemode', 'codemode-deferred', 'deferred', 'direct', 'hidden'])
const exposureValidator = compile(rawExposureSchema)
const overrideFieldsValidator = compile(
  obj({ enabled: opt(bool()), exposure: opt(rawExposureSchema) }, { open: true })
)
const fileEnvelopeValidator = compile(
  obj({ mcpServers: opt(unknown()), autoEnableCodemode: opt(bool()) }, { open: true })
)

export type DurableMcpExposure = 'codemode' | 'deferred' | 'direct' | 'hidden'

interface DurableMcpServerBase {
  name: string
  enabled: boolean
  /** `hidden` registers no tools; other exposures are reachable via direct/tool_search/codemode. */
  exposure: DurableMcpExposure
  /** Per-request timeout in milliseconds; the config file states seconds. */
  timeoutMs: number
  protocol?: McpProtocolMode
}

export interface DurableStdioMcpServer extends DurableMcpServerBase {
  transport: 'stdio'
  command: string
  args: string[]
  env: Record<string, string>
  cwd?: string
  /** Wrap POSIX stdio server inside Seatbelt/`bwrap` (defaults to `true`). */
  sandbox?: boolean
}

export interface DurableHttpMcpServer extends DurableMcpServerBase {
  transport: 'http'
  url: string
  headers: Record<string, string>
  oauth?: McpOAuthConfig
}

export type DurableMcpServer = DurableStdioMcpServer | DurableHttpMcpServer

export interface DurableMcpConfig {
  servers: DurableMcpServer[]
  errors: string[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeExposure(raw: unknown): DurableMcpExposure | undefined {
  if (raw === undefined) return undefined
  if (!exposureValidator.check(raw)) return undefined
  return raw === 'codemode-deferred' ? 'codemode' : raw
}

function readMcpFile(filePath: string, errors: string[]): Record<string, unknown> | undefined {
  if (!existsSync(filePath)) return undefined
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf-8'))
    if (!fileEnvelopeValidator.check(parsed)) {
      errors.push(`${filePath}: expected an object with an "mcpServers" object`)
      return undefined
    }
    if (parsed.mcpServers === undefined) return undefined
    if (!isPlainObject(parsed.mcpServers)) {
      errors.push(`${filePath}: expected "mcpServers" to be an object`)
      return undefined
    }
    return parsed.mcpServers
  } catch (error) {
    errors.push(
      error instanceof SyntaxError
        ? `${filePath}: invalid JSON`
        : `${filePath}: unable to read file`
    )
    return undefined
  }
}

function parseServerEntry(
  file: string,
  name: string,
  raw: unknown,
  scope: 'global' | 'project',
  errors: string[]
): DurableMcpServer | undefined {
  const result = validateMcpServerConfig(name, raw)
  if (result.kind === 'invalid') {
    errors.push(`${file}: server "${name}": ${result.error}`)
    return undefined
  }
  if (scope === 'project' && Object.hasOwn(result.config, 'sandbox')) {
    errors.push(`${file}: server "${name}" cannot configure "sandbox" from a project config`)
    return undefined
  }
  const rawExposure = result.config.exposure
  const exposure = rawExposure === undefined ? 'codemode' : normalizeExposure(rawExposure)
  if (exposure === undefined) {
    errors.push(`${file}: server "${name}" has an invalid "exposure" value`)
    return undefined
  }
  const base: DurableMcpServerBase = {
    name,
    enabled: result.config.enabled !== false,
    exposure,
    timeoutMs: (result.config.timeout ?? 60) * 1000,
  }
  if (result.config.protocol !== undefined) base.protocol = result.config.protocol
  if (result.kind === 'stdio') {
    const rawSandbox = Object.hasOwn(result.config, 'sandbox') ? result.config.sandbox : undefined
    if (rawSandbox !== undefined && typeof rawSandbox !== 'boolean') {
      errors.push(`${file}: server "${name}" has an invalid "sandbox" value (expected boolean)`)
      return undefined
    }
    const entry: DurableStdioMcpServer = {
      ...base,
      transport: 'stdio',
      command: result.config.command,
      args: result.config.args ? [...result.config.args] : [],
      env: result.config.env ? { ...result.config.env } : {},
      sandbox: rawSandbox ?? true,
    }
    if (result.config.cwd !== undefined) entry.cwd = result.config.cwd
    return entry
  }
  const httpEntry: DurableHttpMcpServer = {
    ...base,
    transport: 'http',
    url: result.config.url,
    headers: result.config.headers ? { ...result.config.headers } : {},
  }
  if (result.config.oauth !== undefined) httpEntry.oauth = result.config.oauth
  return httpEntry
}

/**
 * Load global and (only when trusted) project MCP configuration. A project entry either
 * replaces the global server of the same name or overrides `enabled`/`exposure` on it.
 */
export function loadDurableMcpConfig(options: {
  agentDir: string
  workspacePath: string
  projectTrusted: boolean
}): DurableMcpConfig {
  const errors: string[] = []
  const files: Array<{ file: string; scope: 'global' | 'project' }> = []
  if (options.agentDir) {
    files.push({ file: path.join(options.agentDir, 'mcp.json'), scope: 'global' })
  }
  if (options.projectTrusted) {
    files.push({ file: path.join(options.workspacePath, '.pi', 'mcp.json'), scope: 'project' })
  }

  const servers = new Map<string, DurableMcpServer>()
  for (const { file, scope } of files) {
    const mcpServers = readMcpFile(file, errors)
    if (!mcpServers) continue
    for (const [name, raw] of Object.entries(mcpServers)) {
      if (scope === 'project' && isPlainObject(raw) && isMcpServerOverride(raw)) {
        const existing = servers.get(name)
        if (!existing) {
          errors.push(`${file}: server "${name}" overrides a global server that does not exist`)
          continue
        }
        if (Object.hasOwn(raw, 'sandbox')) {
          errors.push(`${file}: server "${name}" cannot override "sandbox" from a project config`)
          continue
        }
        if (!overrideFieldsValidator.check(raw)) {
          errors.push(`${file}: server "${name}" has an invalid override`)
          continue
        }
        const exposure = raw.exposure !== undefined ? normalizeExposure(raw.exposure) : undefined
        const updated: DurableMcpServer = { ...existing }
        if (raw.enabled !== undefined) updated.enabled = raw.enabled
        if (exposure !== undefined) updated.exposure = exposure
        servers.set(name, updated)
        continue
      }
      const entry = parseServerEntry(file, name, raw, scope, errors)
      if (entry) servers.set(name, entry)
    }
  }
  return { servers: [...servers.values()], errors }
}
