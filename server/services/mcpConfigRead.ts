/**
 * mcpConfigRead — secret-stripping config readers for `~/.pi/agent/mcp.json`,
 * `<cwd>/.pi/mcp.json`, and Pi `settings.json` built-in/tool flags.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { McpServerStatus } from '../../src/lib/ipc/customizations'
import { canonicalMcpServerUrl, isOAuthEligibleHttpServer } from './mcpOAuthUrl'

const rawExposureSchema = z.enum(['codemode', 'codemode-deferred', 'deferred', 'direct', 'hidden'])

const rawMcpFileSchema = z.object({
  mcpServers: z.record(z.string(), z.unknown()).optional(),
  autoEnableCodemode: z.boolean().optional(),
})

const rawServerSchema = z.object({
  type: z.string().optional(),
  command: z.string().optional(),
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  oauth: z.unknown().optional(),
  exposure: rawExposureSchema.optional(),
  enabled: z.boolean().optional(),
})

const rawSettingsSchema = z.object({
  extensions: z.array(z.string()).optional(),
  defaultTools: z.array(z.string()).optional(),
})

export interface ParsedServerEntry {
  server: McpServerStatus
  isOverride: boolean
  explicitExposure?: McpServerStatus['exposure']
  explicitEnabled?: boolean
  /** Main-process-only canonical URL for OAuth status lookup; never forwarded over IPC. */
  canonicalUrl?: string
  /** Main-process-only OAuth eligibility flag; never forwarded over IPC. */
  oauthEligible?: boolean
}

export interface LoadedMcpFile {
  entries: ParsedServerEntry[]
  autoEnableCodemode?: boolean
}

export interface SettingsFlags {
  disabledBuiltins: Set<string>
  enabledTools: Set<string>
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

export function loadMcpFile(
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
    const isOverride =
      parsed.data.command === undefined &&
      parsed.data.url === undefined &&
      parsed.data.type === undefined
    if (transport === 'unknown' && !(scope === 'project' && isOverride)) {
      errors.push(`${label}: server "${name}" has an unsupported or incomplete transport`)
    }
    const server: McpServerStatus = {
      name,
      scope,
      transport,
      exposure: explicitExposure ?? 'codemode',
      enabled: parsed.data.enabled !== false,
      blockedByTrust,
    }
    let canonicalUrl: string | undefined
    let oauthEligible: boolean | undefined
    if (transport === 'stdio' && parsed.data.command) {
      server.command = path.basename(parsed.data.command)
    } else if (transport === 'http' && parsed.data.url) {
      const canonical = canonicalMcpServerUrl(parsed.data.url)
      if (canonical) {
        canonicalUrl = canonical
        server.origin = new URL(canonical).origin
        oauthEligible = isOAuthEligibleHttpServer({
          oauth: parsed.data.oauth,
          headers: parsed.data.headers,
        })
      }
    }
    const entry: ParsedServerEntry = {
      server,
      isOverride,
      explicitExposure,
      explicitEnabled: parsed.data.enabled,
    }
    if (canonicalUrl) entry.canonicalUrl = canonicalUrl
    if (oauthEligible !== undefined) entry.oauthEligible = oauthEligible
    entries.push(entry)
  }
  return { entries, autoEnableCodemode: file.data.autoEnableCodemode }
}

export function readSettingsFlags(options: {
  agentDir: string
  cwd: string | null
  workspaceTrusted: boolean
}): SettingsFlags {
  const disabledBuiltins = new Set<string>()
  const enabledTools = new Set<string>()
  const files = [path.join(options.agentDir, 'settings.json')]
  if (options.cwd && options.workspaceTrusted) {
    files.push(path.join(options.cwd, '.pi', 'settings.json'))
  }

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
      if (tools.some((t) => !t.startsWith('+') && !t.startsWith('-'))) enabledTools.clear()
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

export interface GlobalMcpStdioInfo {
  command: string
  args: string[]
  cwd?: string
  enabled: boolean
  exposure: McpServerStatus['exposure']
  active: boolean
}

const stdioDetailSchema = z.object({
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  enabled: z.boolean().optional(),
  exposure: rawExposureSchema.optional(),
})

/** Read non-secret stdio execution details for a single global server (for confirmation UI). */
export function readGlobalMcpStdioInfo(
  agentDir: string,
  serverName: string
): GlobalMcpStdioInfo | null {
  const filePath = path.join(agentDir, 'mcp.json')
  if (!existsSync(filePath)) return null
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(readFileSync(filePath, 'utf-8'))
  } catch {
    return null
  }
  const file = rawMcpFileSchema.safeParse(parsedJson)
  if (!file.success || !file.data.mcpServers || !Object.hasOwn(file.data.mcpServers, serverName)) {
    return null
  }
  const entry = stdioDetailSchema.safeParse(file.data.mcpServers[serverName])
  if (!entry.success || !entry.data.command?.trim()) return null
  const enabled = entry.data.enabled !== false
  const exposure = normalizeExposure(entry.data.exposure) ?? 'codemode'
  const info: GlobalMcpStdioInfo = {
    command: entry.data.command.trim(),
    args: entry.data.args ?? [],
    enabled,
    exposure,
    active: enabled && exposure !== 'hidden',
  }
  if (entry.data.cwd?.trim()) info.cwd = entry.data.cwd.trim()
  return info
}
