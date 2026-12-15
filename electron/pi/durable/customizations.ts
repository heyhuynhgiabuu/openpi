import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import {
  discoverContextFiles,
  discoverMemoryFiles,
  type DurableContextFile,
  type DurableMemoryFile,
} from './contextFiles'
import { stripFrontmatter } from './frontmatter'
import { scanDurableResources } from './resourceScanner'

/**
 * Pure filesystem customizations discovery for the durable runtime (Stage 2).
 * Zero legacy SDK imports and zero `npm` subprocesses.
 */

export { stripFrontmatter }

/** One skill offered to the durable runtime. */
export interface DurableSkill {
  name: string
  description: string
  filePath: string
  /** Directory bundled files resolve against; skills reference them relatively. */
  baseDir: string
  body: string
  /** Only reachable as `/skill:name`; the prompt section must not offer it to the model. */
  slashOnly: boolean
}

/** One prompt template offered to the durable runtime. */
export interface DurablePromptTemplate {
  name: string
  description: string
  argumentHint: string
  filePath: string
  body: string
}

export interface DurableCustomizations {
  skills: DurableSkill[]
  prompts: DurablePromptTemplate[]
  contextFiles: DurableContextFile[]
  memoryFiles: DurableMemoryFile[]
  diagnostics: CustomizationDiagnostic[]
  /** True when resolved for a remote SSH conversation (local host skill file paths are omitted). */
  isRemote?: boolean
}

export interface CustomizationRoots {
  /** Pi agent dir, e.g. `~/.pi/agent`. */
  userAgentDir: string
  /** Active workspace root; omit for user-scope discovery only. */
  workspacePath?: string | null
  /** Gates project/ancestor `AGENTS.md` / `CLAUDE.md` discovery. */
  projectTrusted?: boolean
}

/**
 * Discover skills, prompt templates, and context files directly from the filesystem.
 * Preserves precedence: project over user, `.pi/*` plus `.agents/*`, ancestor walk, and
 * `disable-model-invocation`.
 */
export async function discoverCustomizations(
  roots: CustomizationRoots
): Promise<DurableCustomizations> {
  const contextFiles = discoverContextFiles({
    userAgentDir: roots.userAgentDir,
    workspacePath: roots.workspacePath,
    projectTrusted: roots.projectTrusted,
  })
  const memoryFiles = discoverMemoryFiles({
    userAgentDir: roots.userAgentDir,
    workspacePath: roots.workspacePath,
    projectTrusted: roots.projectTrusted,
  })
  const scanned = scanDurableResources({
    userAgentDir: roots.userAgentDir,
    workspacePath: roots.workspacePath,
    projectTrusted: roots.projectTrusted,
  })
  const skills: DurableSkill[] = scanned.skills.map((skill) => ({
    name: skill.name,
    description: skill.description,
    filePath: skill.filePath,
    baseDir: skill.baseDir,
    body: skill.body,
    slashOnly: skill.slashOnly,
  }))
  const prompts: DurablePromptTemplate[] = scanned.prompts.map((prompt) => ({
    name: prompt.name,
    description: prompt.description,
    argumentHint: prompt.argumentHint,
    filePath: prompt.filePath,
    body: prompt.body,
  }))
  return { skills, prompts, contextFiles, memoryFiles, diagnostics: scanned.diagnostics }
}
