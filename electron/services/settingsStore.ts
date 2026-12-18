import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

import {
  defaultProjectTrustSchema,
  normalizeOrchestratorSettings,
  normalizeSubagentsSettings,
  rawRecordSchema,
  stringArraySchema,
  type DefaultProjectTrust,
  type OpenPiSettings,
  type OrchestratorSettings,
  type RawSettingsRecord,
  type SubagentsSettings,
} from './settingsSchemas'

export {
  defaultProjectTrustSchema,
  type DefaultProjectTrust,
  type OpenPiSettings,
  type OrchestratorSettings,
  type SubagentModelSetting,
  type SubagentsSettings,
} from './settingsSchemas'

/**
 * Pure JSON + Zod settings store for `~/.pi/agent/settings.json` (global) and
 * `<cwd>/.pi/settings.json` (project, gated by `projectTrusted`).
 * Zero legacy SDK dependency.
 */

export interface OpenPiSettingsReader {
  getGlobalSettings(): OpenPiSettings
  getProjectSettings(): OpenPiSettings
  getDefaultProvider(): string | undefined
  getDefaultModel(): string | undefined
  getDefaultThinkingLevel(): string | undefined
  getModelThinkingLevels(): Record<string, string>
  getDefaultProjectTrust(): DefaultProjectTrust
  getSubagentsSettings(): SubagentsSettings
  getOrchestratorSettings(): OrchestratorSettings
}

export interface OpenPiSettingsStore extends OpenPiSettingsReader {
  getEffectiveSettings(): OpenPiSettings
  setDefaultProjectTrust(value: DefaultProjectTrust): void
  setDefaultModel(provider: string, model: string): void
  setDefaultThinkingLevel(level: string, modelKey?: string): void
  saveSettings(scope: 'global' | 'project', settings: OpenPiSettings): void
}

export interface SettingsStoreOptions {
  agentDir: string
  cwd?: string | null
  /** When false, project `.pi/settings.json` is ignored on read and refused on write. */
  projectTrusted?: boolean
}

export interface SettingsSnapshot {
  global: OpenPiSettings
  project: OpenPiSettings
  effective: OpenPiSettings
}

function normalizeSettingsRecord(raw: RawSettingsRecord): OpenPiSettings & RawSettingsRecord {
  const out: OpenPiSettings & RawSettingsRecord = { ...raw }
  if ('defaultProvider' in raw) {
    const parsed = z.string().safeParse(raw.defaultProvider)
    if (parsed.success) out.defaultProvider = parsed.data
    else delete out.defaultProvider
  }
  if ('defaultModel' in raw) {
    const parsed = z.string().safeParse(raw.defaultModel)
    if (parsed.success) out.defaultModel = parsed.data
    else delete out.defaultModel
  }
  if ('defaultThinkingLevel' in raw) {
    const parsed = z.string().min(1).safeParse(raw.defaultThinkingLevel)
    if (parsed.success) out.defaultThinkingLevel = parsed.data
    else delete out.defaultThinkingLevel
  }
  if ('modelThinkingLevels' in raw) {
    const parsed = z.record(z.string(), z.string()).safeParse(raw.modelThinkingLevels)
    if (parsed.success) out.modelThinkingLevels = parsed.data
    else delete out.modelThinkingLevels
  }
  if ('defaultProjectTrust' in raw) {
    const parsed = defaultProjectTrustSchema.safeParse(raw.defaultProjectTrust)
    if (parsed.success) out.defaultProjectTrust = parsed.data
    else delete out.defaultProjectTrust
  }
  if ('extensions' in raw) {
    const parsed = stringArraySchema.safeParse(raw.extensions)
    if (parsed.success) out.extensions = parsed.data
    else delete out.extensions
  }
  if ('subagents' in raw) {
    const normalized = normalizeSubagentsSettings(raw.subagents)
    if (normalized) out.subagents = normalized
    else delete out.subagents
  }
  if ('orchestrator' in raw) {
    const normalized = normalizeOrchestratorSettings(raw.orchestrator)
    if (normalized) out.orchestrator = normalized
    else delete out.orchestrator
  }
  return out
}

function readRawSettingsFile(
  filePath: string
): { ok: true; data: OpenPiSettings & RawSettingsRecord } | { ok: false } {
  if (!existsSync(filePath)) return { ok: true, data: {} }
  try {
    const parsed = rawRecordSchema.safeParse(JSON.parse(readFileSync(filePath, 'utf-8')))
    if (!parsed.success) return { ok: false }
    return { ok: true, data: normalizeSettingsRecord(parsed.data) }
  } catch {
    return { ok: false }
  }
}

function isPlainRecord(value: unknown): value is RawSettingsRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mergeSettingsRecords(
  base: RawSettingsRecord,
  override: RawSettingsRecord
): RawSettingsRecord {
  const result: RawSettingsRecord = { ...base }
  for (const [key, value] of Object.entries(override)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    const baseValue = result[key]
    if (isPlainRecord(baseValue) && isPlainRecord(value)) {
      result[key] = mergeSettingsRecords(baseValue, value)
    } else if (value !== undefined) {
      result[key] = value
    }
  }
  return result
}

function readSettingsFile(filePath: string): OpenPiSettings & RawSettingsRecord {
  const result = readRawSettingsFile(filePath)
  return result.ok ? result.data : {}
}

function writeSettingsFileAtomic(filePath: string, settings: OpenPiSettings): void {
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(tempPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf-8')
    renameSync(tempPath, filePath)
  } catch (error) {
    try {
      unlinkSync(tempPath)
    } catch {
      // Ignore cleanup errors when atomic write fails.
    }
    throw error
  }
}

/** Read global, project (when trusted), and merged effective settings without throwing. */
export function readSettingsSnapshot(options: SettingsStoreOptions): SettingsSnapshot {
  const globalPath = path.join(options.agentDir, 'settings.json')
  const global = readSettingsFile(globalPath)
  const project =
    options.cwd && options.projectTrusted !== false
      ? readSettingsFile(path.join(options.cwd, '.pi', 'settings.json'))
      : {}
  return {
    global,
    project,
    effective: mergeSettingsRecords(global, project),
  }
}

/** Save global or project `settings.json` atomically after Zod validation. */
export function saveSettings(options: {
  agentDir: string
  cwd?: string | null
  scope: 'global' | 'project'
  settings: OpenPiSettings
}): void {
  const parsed = rawRecordSchema.parse(options.settings)
  const validated = normalizeSettingsRecord(parsed)
  if (options.scope === 'project' && !options.cwd) {
    throw new Error('Cannot save project settings without an active workspace directory')
  }
  const targetPath =
    options.scope === 'global'
      ? path.join(options.agentDir, 'settings.json')
      : path.join(options.cwd ?? options.agentDir, '.pi', 'settings.json')
  writeSettingsFileAtomic(targetPath, validated)
}

/** Create a pure JSON settings store matching the structural contract used by OpenPi hosts. */
export function createOpenPiSettingsStore(options: SettingsStoreOptions): OpenPiSettingsStore {
  const readSnapshot = (): SettingsSnapshot => readSettingsSnapshot(options)

  return {
    getGlobalSettings: () => readSnapshot().global,
    getProjectSettings: () => readSnapshot().project,
    getEffectiveSettings: () => readSnapshot().effective,
    getDefaultProvider: () => readSnapshot().effective.defaultProvider,
    getDefaultModel: () => readSnapshot().effective.defaultModel,
    getDefaultThinkingLevel: () => readSnapshot().effective.defaultThinkingLevel,
    getModelThinkingLevels: () => readSnapshot().effective.modelThinkingLevels ?? {},
    getDefaultProjectTrust: () => readSnapshot().global.defaultProjectTrust ?? 'ask',
    getSubagentsSettings: () => readSnapshot().effective.subagents ?? {},
    getOrchestratorSettings: () => readSnapshot().effective.orchestrator ?? {},
    setDefaultProjectTrust(value: DefaultProjectTrust): void {
      const validated = defaultProjectTrustSchema.parse(value)
      const globalPath = path.join(options.agentDir, 'settings.json')
      const existing = readRawSettingsFile(globalPath)
      if (!existing.ok) {
        throw new Error(`Refusing to overwrite malformed global settings.json at ${globalPath}`)
      }
      writeSettingsFileAtomic(globalPath, { ...existing.data, defaultProjectTrust: validated })
    },
    setDefaultModel(provider: string, model: string): void {
      const validProvider = z.string().min(1).parse(provider)
      const validModel = z.string().min(1).parse(model)
      const globalPath = path.join(options.agentDir, 'settings.json')
      const existing = readRawSettingsFile(globalPath)
      if (!existing.ok) {
        throw new Error(`Refusing to overwrite malformed global settings.json at ${globalPath}`)
      }
      writeSettingsFileAtomic(globalPath, {
        ...existing.data,
        defaultProvider: validProvider,
        defaultModel: validModel,
      })
    },
    setDefaultThinkingLevel(level: string, modelKey?: string): void {
      const validLevel = z.string().min(1).parse(level)
      const globalPath = path.join(options.agentDir, 'settings.json')
      const existing = readRawSettingsFile(globalPath)
      if (!existing.ok) {
        throw new Error(`Refusing to overwrite malformed global settings.json at ${globalPath}`)
      }
      const next: OpenPiSettings & RawSettingsRecord = {
        ...existing.data,
        defaultThinkingLevel: validLevel,
      }
      if (
        modelKey &&
        existing.data.modelThinkingLevels &&
        Object.hasOwn(existing.data.modelThinkingLevels, modelKey)
      ) {
        next.modelThinkingLevels = {
          ...existing.data.modelThinkingLevels,
          [modelKey]: validLevel,
        }
      }
      writeSettingsFileAtomic(globalPath, next)
    },
    saveSettings(scope: 'global' | 'project', settings: OpenPiSettings): void {
      if (scope === 'project' && options.projectTrusted === false) {
        throw new Error('Cannot save project settings for an untrusted workspace')
      }
      saveSettings({
        agentDir: options.agentDir,
        cwd: options.cwd,
        scope,
        settings,
      })
    },
  }
}
