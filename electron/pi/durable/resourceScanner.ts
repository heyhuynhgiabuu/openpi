import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { parseFrontmatter, parseFrontmatterBoolean } from './frontmatter'

const themeFileSchema = z.object({ name: z.string().optional() }).passthrough()

/**
 * Pure filesystem discovery for durable Skills, Prompt Templates, and Themes.
 * Zero `@earendil-works/pi-coding-agent` imports and zero `npm` subprocesses.
 */

export type ScannedScope = 'user' | 'project'

export interface ScannedSkill {
  name: string
  description: string
  filePath: string
  baseDir: string
  body: string
  slashOnly: boolean
  scope: ScannedScope
  source: string
}

export interface ScannedPrompt {
  name: string
  description: string
  argumentHint: string
  filePath: string
  body: string
  scope: ScannedScope
  source: string
}

export interface ScannedTheme {
  name: string
  filePath: string
  scope: ScannedScope
  source: string
}

export interface ScannedResources {
  skills: ScannedSkill[]
  prompts: ScannedPrompt[]
  themes: ScannedTheme[]
  diagnostics: CustomizationDiagnostic[]
}

export interface ResourceScanRoots {
  userAgentDir: string
  workspacePath?: string | null
  /** Optional home dir override for tests; defaults to `os.homedir()`. */
  homeDir?: string
}

interface SkillRoot {
  dir: string
  scope: ScannedScope
  source: string
}

function ancestorDirs(workspacePath: string): string[] {
  const chain: string[] = []
  let current = path.resolve(workspacePath)
  for (;;) {
    chain.push(current)
    if (existsSync(path.join(current, '.git'))) return chain.reverse()
    const parent = path.dirname(current)
    if (parent === current) return [path.resolve(workspacePath)]
    current = parent
  }
}

function skillRootsFor(roots: ResourceScanRoots): SkillRoot[] {
  const home = roots.homeDir ?? os.homedir()
  const list: SkillRoot[] = [
    { dir: path.join(home, '.agents', 'skills'), scope: 'user', source: 'user-global' },
    { dir: path.join(roots.userAgentDir, 'skills'), scope: 'user', source: 'user-global' },
  ]
  if (roots.workspacePath) {
    for (const dir of ancestorDirs(roots.workspacePath)) {
      list.push({
        dir: path.join(dir, '.agents', 'skills'),
        scope: 'project',
        source: 'project-local',
      })
    }
    list.push({
      dir: path.join(roots.workspacePath, '.pi', 'skills'),
      scope: 'project',
      source: 'project-local',
    })
  }
  return list
}

function readSkillFile(filePath: string, root: SkillRoot): ScannedSkill | undefined {
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf-8')
  } catch {
    return undefined
  }
  const { fields, body } = parseFrontmatter(raw)
  const baseDir = path.dirname(filePath)
  const isSkillMd = path.basename(filePath).toLowerCase() === 'skill.md'
  const fallbackName = isSkillMd
    ? path.basename(baseDir)
    : path.basename(filePath, path.extname(filePath))
  const name = (fields.name || fallbackName).trim()
  if (!name) return undefined
  return {
    name,
    description: fields.description ?? '',
    filePath,
    baseDir,
    body,
    slashOnly: parseFrontmatterBoolean(fields['disable-model-invocation']),
    scope: root.scope,
    source: root.source,
  }
}

function readSortedDir(dir: string): string[] {
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir).sort()
  } catch {
    return []
  }
}

function collectSkillFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readSortedDir(dir)) {
    if (entry.startsWith('.')) continue
    const full = path.join(dir, entry)
    try {
      if (statSync(full).isDirectory()) {
        const nested = path.join(full, 'SKILL.md')
        if (existsSync(nested)) files.push(nested)
      } else if (entry.endsWith('.md')) {
        files.push(full)
      }
    } catch {
      continue
    }
  }
  return files
}

function realPathOrResolved(filePath: string): string {
  const resolved = path.resolve(filePath)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

function recordOverride(
  diagnostics: CustomizationDiagnostic[],
  kind: string,
  name: string,
  nextPath: string,
  prevPath: string
): void {
  diagnostics.push({
    type: 'warning',
    message: `${kind} "${name}" at ${nextPath} overrides ${prevPath}`,
    path: nextPath,
  })
}

function scanSkills(
  roots: ResourceScanRoots,
  diagnostics: CustomizationDiagnostic[]
): ScannedSkill[] {
  const byCanonical = new Map<string, { filePath: string; root: SkillRoot }>()
  for (const root of skillRootsFor(roots)) {
    for (const filePath of collectSkillFiles(root.dir)) {
      const canonical = realPathOrResolved(filePath)
      byCanonical.delete(canonical)
      byCanonical.set(canonical, { filePath: path.resolve(filePath), root })
    }
  }
  const byName = new Map<string, ScannedSkill>()
  for (const { filePath, root } of byCanonical.values()) {
    const skill = readSkillFile(filePath, root)
    if (!skill) continue
    const key = skill.name.toLowerCase()
    const previous = byName.get(key)
    if (previous)
      recordOverride(diagnostics, 'Skill', skill.name, skill.filePath, previous.filePath)
    byName.set(key, skill)
  }
  return [...byName.values()]
}

function scopedSubdirs(roots: ResourceScanRoots, subdir: string): SkillRoot[] {
  const dirs: SkillRoot[] = [
    { dir: path.join(roots.userAgentDir, subdir), scope: 'user', source: 'user-global' },
  ]
  if (roots.workspacePath) {
    dirs.push({
      dir: path.join(roots.workspacePath, '.pi', subdir),
      scope: 'project',
      source: 'project-local',
    })
  }
  return dirs
}

function scanPrompts(
  roots: ResourceScanRoots,
  diagnostics: CustomizationDiagnostic[]
): ScannedPrompt[] {
  const byName = new Map<string, ScannedPrompt>()
  for (const root of scopedSubdirs(roots, 'prompts')) {
    for (const entry of readSortedDir(root.dir)) {
      if (!entry.endsWith('.md') || entry.startsWith('.')) continue
      const filePath = path.resolve(root.dir, entry)
      let raw: string
      try {
        raw = readFileSync(filePath, 'utf-8')
      } catch {
        continue
      }
      const { fields, body } = parseFrontmatter(raw)
      const name = (fields.name || path.basename(entry, '.md')).trim()
      if (!name) continue
      const prompt: ScannedPrompt = {
        name,
        description: fields.description ?? '',
        argumentHint: fields['argument-hint'] ?? fields.argumenthint ?? '',
        filePath,
        body,
        scope: root.scope,
        source: root.source,
      }
      const key = name.toLowerCase()
      const previous = byName.get(key)
      if (previous) {
        recordOverride(diagnostics, 'Prompt', prompt.name, prompt.filePath, previous.filePath)
      }
      byName.set(key, prompt)
    }
  }
  return [...byName.values()]
}

function scanThemes(
  roots: ResourceScanRoots,
  diagnostics: CustomizationDiagnostic[]
): ScannedTheme[] {
  const byName = new Map<string, ScannedTheme>()
  for (const root of scopedSubdirs(roots, 'themes')) {
    for (const entry of readSortedDir(root.dir)) {
      if (!entry.endsWith('.json') || entry.startsWith('.')) continue
      const filePath = path.resolve(root.dir, entry)
      try {
        const parsed = themeFileSchema.safeParse(JSON.parse(readFileSync(filePath, 'utf-8')))
        if (!parsed.success) {
          diagnostics.push({
            type: 'warning',
            message: `Invalid theme format in ${filePath}`,
            path: filePath,
          })
          continue
        }
        const fallback = path.basename(entry, '.json')
        const rawName = parsed.data.name?.trim()
        const name = rawName && rawName.length > 0 ? rawName : fallback
        const key = name.toLowerCase()
        const previous = byName.get(key)
        if (previous) recordOverride(diagnostics, 'Theme', name, filePath, previous.filePath)
        byName.set(key, { name, filePath, scope: root.scope, source: root.source })
      } catch (error) {
        diagnostics.push({
          type: 'warning',
          message: `Failed to parse theme ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
          path: filePath,
        })
      }
    }
  }
  return [...byName.values()]
}

/** Pure filesystem discovery for skills, prompt templates, and themes. */
export function scanDurableResources(roots: ResourceScanRoots): ScannedResources {
  const diagnostics: CustomizationDiagnostic[] = []
  const skills = scanSkills(roots, diagnostics)
  const prompts = scanPrompts(roots, diagnostics)
  const themes = scanThemes(roots, diagnostics)
  return { skills, prompts, themes, diagnostics }
}
