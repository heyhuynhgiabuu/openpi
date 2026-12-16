import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Context } from '@earendil-works/chord/context'
import type {
  Agent,
  AgentChange,
  DocumentReader,
  Extension,
  ToolRegistration,
} from '@earendil-works/pi-durable'

/**
 * Pure filesystem discovery for subagent presets (`~/.pi/agent/agents/*.md` and
 * trusted `<workspace>/.pi/agents/*.md`). Project presets override global presets by name.
 */

export const SUBAGENTS_EXTENSION_NAME = 'openpi.subagents'
const READ_ONLY_TOOLS = ['read'] as const

export interface SubagentPreset {
  name: string
  description: string
  instructions: string
  scope: 'global' | 'project'
  readonly: boolean
  tools?: string[]
  skills?: string[]
  denyMcp?: boolean
  denyBrowser?: boolean
  maxTurns?: number
}

export interface SubagentResolveContext {
  conversationId: number
  read: DocumentReader
  context: Context
}

export type SubagentPresetSource =
  | readonly SubagentPreset[]
  | ((
      cwd?: string,
      resolveCtx?: SubagentResolveContext
    ) => readonly SubagentPreset[] | Promise<readonly SubagentPreset[]>)

export type SubagentForeignExtensionsSource = (
  cwd?: string,
  resolveCtx?: SubagentResolveContext
) => readonly Extension[] | Promise<readonly Extension[]>

export const resolveSubagentPresets = async (
  source: SubagentPresetSource,
  cwd?: string,
  resolveCtx?: SubagentResolveContext
): Promise<readonly SubagentPreset[]> =>
  typeof source === 'function' ? await source(cwd, resolveCtx) : source

export const findSubagentPreset = (
  presets: readonly SubagentPreset[],
  name: string | undefined
): SubagentPreset | undefined => {
  if (!name) return undefined
  const key = name.trim().toLowerCase()
  return presets.find((c) => c.name.toLowerCase() === key)
}

function parseFrontmatter(raw: string): { fields: Record<string, string>; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) {
    return { fields: {}, body: normalized.trim() }
  }
  const end = normalized.indexOf('\n---', 4)
  if (end === -1) return { fields: {}, body: normalized.trim() }
  const block = normalized.slice(4, end)
  const body = normalized
    .slice(end + 4)
    .replace(/^\n/, '')
    .trim()
  const fields: Record<string, string> = {}
  for (const line of block.split('\n')) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    const value = line
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, '')
    if (key && value) fields[key] = value
  }
  return { fields, body }
}

function parseToolsList(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined
  const cleaned = raw.replace(/^\[|\]$/g, '')
  const items = cleaned
    .split(',')
    .map((item) => item.trim().replace(/^["']|["']$/g, ''))
    .filter((item) => item.length > 0)
  return items.length > 0 ? items : undefined
}

function parseAgentFile(filePath: string, scope: 'global' | 'project'): SubagentPreset | undefined {
  let source: string
  try {
    source = readFileSync(filePath, 'utf-8')
  } catch {
    return undefined
  }
  const { fields, body } = parseFrontmatter(source)
  const fallbackName = path.basename(filePath, path.extname(filePath))
  const name = (fields.name || fallbackName).trim()
  if (!name) return undefined

  const readonly = fields.readonly === 'true'
  const tools = parseToolsList(fields.tools)
  const skills = parseToolsList(fields.skills)
  const parsedTurns = fields.maxturns ? Number.parseInt(fields.maxturns, 10) : Number.NaN
  const preset: SubagentPreset = {
    name,
    description: fields.description ?? '',
    instructions: body,
    scope,
    readonly,
  }
  if (tools) preset.tools = tools
  if (skills) preset.skills = skills
  if (fields.denymcp === 'true') preset.denyMcp = true
  if (fields.denybrowser === 'true') preset.denyBrowser = true
  if (Number.isInteger(parsedTurns) && parsedTurns > 0) preset.maxTurns = parsedTurns
  return preset
}

function readAgentDir(dir: string, scope: 'global' | 'project'): SubagentPreset[] {
  if (!existsSync(dir)) return []
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  const presets: SubagentPreset[] = []
  for (const entry of entries.sort()) {
    if (!entry.endsWith('.md')) continue
    const preset = parseAgentFile(path.join(dir, entry), scope)
    if (preset) presets.push(preset)
  }
  return presets
}

export function discoverSubagentPresets(options: {
  userAgentDir?: string
  workspacePath?: string | null
  projectTrusted?: boolean
}): SubagentPreset[] {
  const byName = new Map<string, SubagentPreset>()
  if (options.userAgentDir) {
    for (const preset of readAgentDir(path.join(options.userAgentDir, 'agents'), 'global')) {
      byName.set(preset.name.toLowerCase(), preset)
    }
  }
  if (options.projectTrusted === true && options.workspacePath) {
    for (const preset of readAgentDir(
      path.join(options.workspacePath, '.pi', 'agents'),
      'project'
    )) {
      byName.set(preset.name.toLowerCase(), preset)
    }
  }
  return [...byName.values()]
}

/**
 * Convert an optional subagent preset into a Durable `AgentChange` for the child conversation.
 * Always removes `openpi.subagents` to prevent recursive subagent spawning, and enforces
 * read-only presets by restricting tools to the read-only subset (never write/edit/bash/codemode).
 */
export function buildChildAgentChange(
  preset: SubagentPreset | undefined,
  parentAgent: Pick<Agent, 'extensions' | 'tools' | 'callable'>,
  extraRemovedExtensions?: readonly Extension[]
): AgentChange {
  const subagentsExt: Extension | undefined = parentAgent.extensions.find(
    (ext) => ext.name === SUBAGENTS_EXTENSION_NAME
  )
  const removed: Extension[] = []
  if (subagentsExt) removed.push(subagentsExt)
  for (const ext of extraRemovedExtensions ?? []) {
    if (!removed.some((r) => r.name === ext.name)) removed.push(ext)
  }
  const extensions = removed.length > 0 ? { remove: removed } : undefined

  const availableTools = new Map<string, ToolRegistration>()
  for (const tool of [...parentAgent.tools, ...parentAgent.callable]) {
    if (!availableTools.has(tool.name)) availableTools.set(tool.name, tool)
  }

  let tools: readonly ToolRegistration[] | undefined
  if (preset?.readonly) {
    const requested = preset.tools
      ? preset.tools.filter((name) => READ_ONLY_TOOLS.some((allowed) => allowed === name))
      : [...READ_ONLY_TOOLS]
    const names = requested.length > 0 ? requested : [...READ_ONLY_TOOLS]
    tools = names
      .map((name) => availableTools.get(name))
      .filter((tool): tool is ToolRegistration => tool !== undefined)
  } else if (preset?.tools && preset.tools.length > 0) {
    tools = preset.tools
      .map((name) => availableTools.get(name))
      .filter((tool): tool is ToolRegistration => tool !== undefined)
  }

  let instructions = preset?.instructions
  if (preset?.readonly && preset.tools?.length) {
    const stripped = preset.tools.filter((name) => !READ_ONLY_TOOLS.some((ok) => ok === name))
    if (stripped.length > 0) {
      const note = `[OpenPi policy: this read-only subagent is restricted to \`read\`; requested tools (${stripped.join(', ')}) are unavailable.]`
      instructions = instructions ? `${instructions}\n\n${note}` : note
    }
  }

  const change: { -readonly [K in keyof AgentChange]: AgentChange[K] } = {}
  if (extensions) change.extensions = extensions
  if (instructions) change.instructions = instructions
  if (preset?.maxTurns !== undefined) change.maxTurns = preset.maxTurns
  if (tools) change.tools = tools
  return change
}
