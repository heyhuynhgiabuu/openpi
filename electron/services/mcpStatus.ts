/**
 * mcpStatus — read-only main-process inspector for Pi built-in extensions
 * (`mcp`, `codemode`, `tool-search`) and configured MCP servers.
 *
 * Security boundary: NEVER forward `env` values, HTTP `headers`, raw `url` strings
 * (credentials, path, query, or hash), `args`, or raw `JSON.parse`/`fs` error messages
 * over IPC. Only server names, scope, transport kind, exposure, enabled/trust status,
 * `path.basename(command)`, sanitized HTTP `origin` (`protocol//host`), and static error
 * labels cross to the renderer.
 */

import path from 'node:path'
import type {
  BuiltinToolStatus,
  McpBuiltinStatus,
  McpOAuthStatus,
  McpServerStatus,
} from '../../src/lib/ipc/customizations'
import { loadMcpFile, type ParsedServerEntry, readSettingsFlags } from './mcpConfigRead'

type RuntimePreference = 'sdk' | 'durable'

function withOAuthStatus(
  entry: ParsedServerEntry,
  oauthStatusForUrl?: (canonicalUrl: string) => McpOAuthStatus
): McpServerStatus {
  if (
    !oauthStatusForUrl ||
    entry.server.transport !== 'http' ||
    entry.server.blockedByTrust ||
    !entry.oauthEligible ||
    !entry.canonicalUrl
  ) {
    return entry.server
  }
  return { ...entry.server, oauthStatus: oauthStatusForUrl(entry.canonicalUrl) }
}

function mergeServers(
  globalEntries: ParsedServerEntry[],
  projectEntries: ParsedServerEntry[],
  workspaceTrusted: boolean,
  errors: string[],
  oauthStatusForUrl?: (canonicalUrl: string) => McpOAuthStatus
): McpServerStatus[] {
  if (!workspaceTrusted) {
    return [
      ...globalEntries.map((e) => withOAuthStatus(e, oauthStatusForUrl)),
      ...projectEntries.map((e) => withOAuthStatus(e, oauthStatusForUrl)),
    ]
  }
  const byName = new Map<string, ParsedServerEntry>()
  for (const entry of globalEntries) byName.set(entry.server.name, entry)
  for (const entry of projectEntries) {
    const existing = byName.get(entry.server.name)
    if (entry.isOverride) {
      if (!existing) {
        errors.push(
          `project .pi/mcp.json: server "${entry.server.name}" overrides a global server that does not exist`
        )
        continue
      }
      byName.set(entry.server.name, {
        ...existing,
        server: {
          ...existing.server,
          scope: 'project',
          enabled: entry.explicitEnabled ?? existing.server.enabled,
          exposure: entry.explicitExposure ?? existing.server.exposure,
        },
      })
    } else {
      byName.set(entry.server.name, entry)
    }
  }
  return [...byName.values()].map((e) => withOAuthStatus(e, oauthStatusForUrl))
}

function buildDurableBuiltins(
  activeServers: McpServerStatus[],
  codemodeEnabled: boolean,
  toolSearchEnabled: boolean
): BuiltinToolStatus[] {
  const activeCount = activeServers.length
  return [
    {
      id: 'mcp',
      enabled: true,
      activeByDefault: activeCount > 0,
      note:
        activeCount > 0
          ? `${activeCount} active MCP server${activeCount === 1 ? '' : 's'} (stdio & HTTP bridged in durable).`
          : 'Standby until a stdio or HTTP server is configured in mcp.json.',
    },
    {
      id: 'codemode',
      enabled: codemodeEnabled,
      activeByDefault: codemodeEnabled,
      note: codemodeEnabled
        ? 'Active via durable codemode (QuickJS worker sandbox).'
        : 'Disabled via -builtin:codemode in settings.json.',
    },
    {
      id: 'tool-search',
      enabled: toolSearchEnabled,
      activeByDefault: toolSearchEnabled,
      note: !toolSearchEnabled
        ? 'Disabled via -builtin:tool-search in settings.json.'
        : activeCount > 0
          ? 'Active for deferred tool discovery (browser, background subagents, and MCP).'
          : 'Active for deferred tool discovery (browser and background subagents).',
    },
  ]
}

export function inspectMcpAndBuiltins(options: {
  agentDir: string
  cwd: string | null
  workspaceTrusted: boolean
  runtime: RuntimePreference
  oauthStatusForUrl?: (canonicalUrl: string) => McpOAuthStatus
}): McpBuiltinStatus {
  const errors: string[] = []
  const globalFile = loadMcpFile(path.join(options.agentDir, 'mcp.json'), 'global', false, errors)
  const projectFile = options.cwd
    ? loadMcpFile(
        path.join(options.cwd, '.pi', 'mcp.json'),
        'project',
        !options.workspaceTrusted,
        errors
      )
    : { entries: [] }

  const servers = mergeServers(
    globalFile.entries,
    projectFile.entries,
    options.workspaceTrusted,
    errors,
    options.oauthStatusForUrl
  )
  const activeServers = servers.filter(
    (s) => s.enabled && !s.blockedByTrust && s.exposure !== 'hidden' && s.transport !== 'unknown'
  )

  if (options.runtime === 'durable') {
    const { disabledBuiltins } = readSettingsFlags(options)
    const { disabledBuiltins: globalDisabled } = readSettingsFlags({
      agentDir: options.agentDir,
      cwd: '',
      workspaceTrusted: false,
    })
    return {
      builtins: buildDurableBuiltins(
        activeServers,
        !disabledBuiltins.has('codemode') && !globalDisabled.has('codemode'),
        !disabledBuiltins.has('tool-search') && !globalDisabled.has('tool-search')
      ),
      servers,
      errors,
    }
  }

  if (!options.workspaceTrusted) {
    const blockedNote =
      'Blocked until workspace is trusted (SDK disables extensions in untrusted workspaces).'
    return {
      builtins: [
        { id: 'mcp', enabled: false, activeByDefault: false, note: blockedNote },
        { id: 'codemode', enabled: false, activeByDefault: false, note: blockedNote },
        { id: 'tool-search', enabled: false, activeByDefault: false, note: blockedNote },
      ],
      servers,
      errors,
    }
  }

  const autoEnableCodemode = projectFile.autoEnableCodemode ?? globalFile.autoEnableCodemode ?? true
  const { disabledBuiltins, enabledTools } = readSettingsFlags(options)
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
      (mcpEnabled && activeServers.some((s) => s.exposure === 'deferred')))

  const builtins: BuiltinToolStatus[] = [
    {
      id: 'mcp',
      enabled: mcpEnabled,
      activeByDefault: mcpEnabled && activeServers.length > 0,
      note: !mcpEnabled
        ? 'Disabled via -builtin:mcp in settings.json.'
        : activeServers.length > 0
          ? `${activeServers.length} active MCP server${activeServers.length === 1 ? '' : 's'}.`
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
