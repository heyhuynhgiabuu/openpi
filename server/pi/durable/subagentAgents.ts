import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Context } from '@earendil-works/chord/context'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type {
  Agent,
  AgentChange,
  DocumentReader,
  Extension,
  ModelRef,
  ToolRegistration,
} from '@earendil-works/pi-durable'
import type { SubagentsSettings } from '../../services/settingsSchemas'
import { ASK_EXTENSION_NAME } from './askQuestion'
import { ORCHESTRATOR_EXTENSION_NAME } from './orchestratorDoc'
import { parseSubagentModelSpecs, type SubagentModelSpec } from './subagentModels'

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
  model?: string
  models?: string[]
  modelSpecs?: readonly SubagentModelSpec[]
  thinking?: string
  tools?: string[]
  disallowedTools?: string[]
  skills?: string[]
  hidden?: boolean
  proactive?: boolean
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

export type SubagentSettingsSource = (
  cwd?: string,
  resolveCtx?: SubagentResolveContext
) => SubagentsSettings | Promise<SubagentsSettings>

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
  let currentKey: string | undefined
  for (const line of block.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('- ') && currentKey) {
      const item = trimmed
        .slice(2)
        .trim()
        .replace(/^["']|["']$/g, '')
      if (item) {
        fields[currentKey] = fields[currentKey] ? `${fields[currentKey]}, ${item}` : item
      }
      continue
    }
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    const value = line
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, '')
    if (key) {
      currentKey = key
      if (value) fields[key] = value
    }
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
  const disallowedTools = parseToolsList(fields.disallowed_tools ?? fields.disallowedtools)
  const skills = parseToolsList(fields.skills)
  const thinkingRaw = fields.thinking ?? fields.thinkinglevel
  const modelSpecs = parseSubagentModelSpecs(fields.models, fields.model, thinkingRaw)
  const rawTurns = fields.max_turns ?? fields.maxturns
  const parsedTurns = rawTurns ? Number.parseInt(rawTurns, 10) : Number.NaN
  const preset: SubagentPreset = {
    name,
    description: fields.description ?? '',
    instructions: body,
    scope,
    readonly,
  }
  if (modelSpecs.length > 0) {
    preset.modelSpecs = modelSpecs
    preset.models = modelSpecs.map((spec) => spec.model)
    preset.model = modelSpecs[0]?.model
    const firstThinking = modelSpecs[0]?.thinking ?? thinkingRaw
    if (firstThinking) preset.thinking = firstThinking
  } else if (thinkingRaw) {
    preset.thinking = thinkingRaw
  }
  if (tools) preset.tools = tools
  if (disallowedTools) preset.disallowedTools = disallowedTools
  if (skills) preset.skills = skills
  if (fields.hidden === 'true') preset.hidden = true
  if (fields.proactive === 'true') preset.proactive = true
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
  extraRemovedExtensions?: readonly Extension[],
  resolvedModel?: { model?: ModelRef; thinkingLevel?: ModelThinkingLevel }
): AgentChange {
  const removed: Extension[] = []
  for (const name of [SUBAGENTS_EXTENSION_NAME, ORCHESTRATOR_EXTENSION_NAME, ASK_EXTENSION_NAME]) {
    const ext = parentAgent.extensions.find((candidate) => candidate.name === name)
    if (ext) removed.push(ext)
  }
  for (const ext of extraRemovedExtensions ?? []) {
    if (!removed.some((r) => r.name === ext.name)) removed.push(ext)
  }
  const extensions = removed.length > 0 ? { remove: removed } : undefined

  const availableTools = new Map<string, ToolRegistration>()
  for (const tool of [...parentAgent.tools, ...parentAgent.callable]) {
    if (!availableTools.has(tool.name)) availableTools.set(tool.name, tool)
  }

  const disallowed = new Set(preset?.disallowedTools ?? [])
  const isSubagentTool = (name: string) => name === 'subagent' || name.startsWith('subagent_')

  let tools: readonly ToolRegistration[] | undefined
  if (preset?.readonly) {
    const requested = preset.tools
      ? preset.tools.filter((name) => READ_ONLY_TOOLS.some((allowed) => allowed === name))
      : [...READ_ONLY_TOOLS]
    const names = (requested.length > 0 ? requested : [...READ_ONLY_TOOLS]).filter(
      (name) => !disallowed.has(name)
    )
    tools = names
      .map((name) => availableTools.get(name))
      .filter((tool): tool is ToolRegistration => tool !== undefined)
  } else if (preset?.tools && preset.tools.length > 0) {
    tools = preset.tools
      .filter((name) => !disallowed.has(name) && !isSubagentTool(name))
      .map((name) => availableTools.get(name))
      .filter((tool): tool is ToolRegistration => tool !== undefined)
  } else if (disallowed.size > 0) {
    tools = [...availableTools.values()].filter(
      (tool) => !disallowed.has(tool.name) && !isSubagentTool(tool.name)
    )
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
  if (resolvedModel?.model) change.model = resolvedModel.model
  if (resolvedModel?.thinkingLevel) change.thinkingLevel = resolvedModel.thinkingLevel
  return change
}
