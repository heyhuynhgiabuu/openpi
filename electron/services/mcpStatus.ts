/**
 * mcpStatus — read-only main-process inspector for Pi built-in extensions
 * (`mcp`, `codemode`, `tool-search`) and configured MCP servers.
 *
 * Security boundary: NEVER forward `env` values, HTTP `headers`, `url` strings,
 * `args`, or raw `JSON.parse`/`fs` error messages over IPC. Only server names,
 * scope, transport kind, exposure, enabled/trust status, `path.basename(command)`,
 * and static error labels cross to the renderer.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type {
  BuiltinToolStatus,
  McpBuiltinStatus,
  McpServerStatus,
} from '../../src/lib/ipc/customizations'
import type { RuntimePreference } from '../pi/runtimePreference'

const rawExposureSchema = z.enum(['codemode', 'codemode-deferred', 'deferred', 'direct', 'hidden'])

const rawMcpFileSchema = z.object({
  mcpServers: z.record(z.string(), z.unknown()).optional(),
  autoEnableCodemode: z.boolean().optional(),
})

const rawServerSchema = z.object({
  type: z.string().optional(),
  command: z.string().optional(),
  url: z.string().optional(),
  exposure: rawExposureSchema.optional(),
  enabled: z.boolean().optional(),
})

const rawSettingsSchema = z.object({
  extensions: z.array(z.string()).optional(),
  defaultTools: z.array(z.string()).optional(),
})

interface ParsedServerEntry {
  server: McpServerStatus
  isOverride: boolean
  explicitExposure?: McpServerStatus['exposure']
  explicitEnabled?: boolean
}

interface LoadedMcpFile {
  entries: ParsedServerEntry[]
  autoEnableCodemode?: boolean
}

function normalizeExposure(
  raw: z.infer<typeof rawExposureSchema> | undefined
): McpServerStatus['exposure'] | undefined {
  if (raw === undefined) return undefined
  return raw === 'codemode-deferred' ? 'codemode' : raw
}

function classifyTransport(raw: z.infer<typeof rawServerSchema>): McpServerStatus['transport'] {
  if (raw.type === 'sse') return 'unknown'
  if (
    raw.type === 'http' ||
    raw.type === 'streamable-http' ||
    (raw.url && raw.url.trim().length > 0)
  ) {
    return 'http'
  }
  if (raw.command && raw.command.trim().length > 0) return 'stdio'
  return 'unknown'
}

function loadMcpFile(
  filePath: string,
  scope: 'global' | 'project',
  blockedByTrust: boolean,
  errors: string[]
): LoadedMcpFile {
  if (!existsSync(filePath)) return { entries: [] }
  const label = scope === 'global' ? 'global mcp.json' : 'project .pi/mcp.json'
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(readFileSync(filePath, 'utf-8'))
  } catch (error) {
    errors.push(
      error instanceof SyntaxError ? `${label}: invalid JSON` : `${label}: unable to read file`
    )
    return { entries: [] }
  }

  const file = rawMcpFileSchema.safeParse(parsedJson)
  if (!file.success) {
    errors.push(`${label}: expected a JSON object with an optional "mcpServers" object`)
    return { entries: [] }
  }

  const entries: ParsedServerEntry[] = []
  for (const [name, value] of Object.entries(file.data.mcpServers ?? {})) {
    const parsed = rawServerSchema.safeParse(value)
    if (!parsed.success) {
      errors.push(`${label}: server "${name}" has an invalid configuration`)
      continue
    }
    const explicitExposure = normalizeExposure(parsed.data.exposure)
    const transport = classifyTransport(parsed.data)
    const server: McpServerStatus = {
      name,
      scope,
      transport,
      exposure: explicitExposure ?? 'codemode',
      enabled: parsed.data.enabled !== false,
      blockedByTrust,
    }
    if (transport === 'stdio' && parsed.data.command) {
      server.command = path.basename(parsed.data.command)
    }
    entries.push({
      server,
      isOverride:
        parsed.data.command === undefined &&
        parsed.data.url === undefined &&
        parsed.data.type === undefined,
      explicitExposure,
      explicitEnabled: parsed.data.enabled,
    })
  }
  return { entries, autoEnableCodemode: file.data.autoEnableCodemode }
}

function mergeServers(
  globalEntries: ParsedServerEntry[],
  projectEntries: ParsedServerEntry[],
  workspaceTrusted: boolean
): McpServerStatus[] {
  if (!workspaceTrusted) {
    return [...globalEntries.map((e) => e.server), ...projectEntries.map((e) => e.server)]
  }
  const byName = new Map<string, McpServerStatus>()
  for (const entry of globalEntries) byName.set(entry.server.name, entry.server)
  for (const entry of projectEntries) {
    const existing = byName.get(entry.server.name)
    if (entry.isOverride && existing) {
      byName.set(entry.server.name, {
        ...existing,
        scope: 'project',
        enabled: entry.explicitEnabled ?? existing.enabled,
        exposure: entry.explicitExposure ?? existing.exposure,
      })
    } else {
      byName.set(entry.server.name, entry.server)
    }
  }
  return [...byName.values()]
}

function readSettingsFlags(options: { agentDir: string; cwd: string; workspaceTrusted: boolean }): {
  disabledBuiltins: Set<string>
  enabledTools: Set<string>
} {
  const disabledBuiltins = new Set<string>()
  const enabledTools = new Set<string>()
  const files = [path.join(options.agentDir, 'settings.json')]
  if (options.workspaceTrusted) files.push(path.join(options.cwd, '.pi', 'settings.json'))

  for (const filePath of files) {
    if (!existsSync(filePath)) continue
    try {
      const parsed = rawSettingsSchema.safeParse(JSON.parse(readFileSync(filePath, 'utf-8')))
      if (!parsed.success) continue
      for (const ext of parsed.data.extensions ?? []) {
        if (ext.startsWith('-builtin:')) disabledBuiltins.add(ext.slice('-builtin:'.length))
        else if (ext.startsWith('+builtin:')) disabledBuiltins.delete(ext.slice('+builtin:'.length))
      }
      const tools = parsed.data.defaultTools ?? []
      if (tools.some((t) => !t.startsWith('+') && !t.startsWith('-'))) {
        enabledTools.clear()
      }
      for (const tool of tools) {
        if (tool.startsWith('+')) enabledTools.add(tool.slice(1))
        else if (tool.startsWith('-')) enabledTools.delete(tool.slice(1))
        else enabledTools.add(tool)
      }
    } catch {
      // Malformed settings.json is already surfaced by Pi's SettingsManager diagnostics.
    }
  }
  return { disabledBuiltins, enabledTools }
}

export function inspectMcpAndBuiltins(options: {
  agentDir: string
  cwd: string
  workspaceTrusted: boolean
  runtime: RuntimePreference
}): McpBuiltinStatus {
  const errors: string[] = []
  const globalFile = loadMcpFile(path.join(options.agentDir, 'mcp.json'), 'global', false, errors)
  const projectFile = loadMcpFile(
    path.join(options.cwd, '.pi', 'mcp.json'),
    'project',
    !options.workspaceTrusted,
    errors
  )

  const servers = mergeServers(globalFile.entries, projectFile.entries, options.workspaceTrusted)
  const autoEnableCodemode =
    (options.workspaceTrusted ? projectFile.autoEnableCodemode : undefined) ??
    globalFile.autoEnableCodemode ??
    true

  const { disabledBuiltins, enabledTools } = readSettingsFlags(options)
  const activeServers = servers.filter(
    (s) => s.enabled && !s.blockedByTrust && s.exposure !== 'hidden'
  )
  const mcpEnabled = !disabledBuiltins.has('mcp')
  const codemodeEnabled = !disabledBuiltins.has('codemode')
  const toolSearchEnabled = !disabledBuiltins.has('tool-search')

  const codemodeActive =
    codemodeEnabled &&
    (enabledTools.has('codemode') ||
      (autoEnableCodemode && mcpEnabled && activeServers.some((s) => s.exposure === 'codemode')))
  const toolSearchActive =
    toolSearchEnabled &&
    (enabledTools.has('tool_search') ||
      (mcpEnabled &&
        (options.runtime === 'durable'
          ? activeServers.length > 0
          : activeServers.some((s) => s.exposure === 'deferred'))))

  const builtins: BuiltinToolStatus[] = [
    {
      id: 'mcp',
      enabled: mcpEnabled,
      activeByDefault: mcpEnabled && activeServers.length > 0,
      note: !mcpEnabled
        ? 'Disabled via -builtin:mcp in settings.json.'
        : activeServers.length > 0
          ? `${activeServers.length} active MCP server${activeServers.length === 1 ? '' : 's'}${
              options.runtime === 'durable' ? ' (durable bridges stdio servers)' : ''
            }.`
          : 'Standby until a server is configured in mcp.json.',
    },
    {
      id: 'codemode',
      enabled: codemodeEnabled,
      activeByDefault: codemodeActive,
      note: !codemodeEnabled
        ? 'Disabled via -builtin:codemode in settings.json.'
        : codemodeActive
          ? 'Active via defaultTools (+codemode) or codemode-exposed MCP servers.'
          : 'Standby until defaultTools includes +codemode or an MCP server uses codemode.',
    },
    {
      id: 'tool-search',
      enabled: toolSearchEnabled,
      activeByDefault: toolSearchActive,
      note: !toolSearchEnabled
        ? 'Disabled via -builtin:tool-search in settings.json.'
        : toolSearchActive
          ? 'Active for deferred tool discovery.'
          : 'Standby until defaultTools includes +tool_search or deferred MCP servers exist.',
    },
  ]

  return { builtins, servers, errors }
}
