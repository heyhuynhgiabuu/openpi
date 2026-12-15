import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'

/** Helpers shared by the durable resource scanners (skills, prompts, themes). */

export type ScannedScope = 'user' | 'project'

export interface ResourceScanRoots {
  userAgentDir: string
  workspacePath?: string | null
  /** Gates project-local `.pi/*` and `.agents/*` discovery (default false when omitted). */
  projectTrusted?: boolean
  /** Optional home dir override for tests; defaults to `os.homedir()`. */
  homeDir?: string
}

export interface SkillRoot {
  dir: string
  scope: ScannedScope
  source: string
}

export function readSortedDir(dir: string): string[] {
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir).sort()
  } catch {
    return []
  }
}

export function recordOverride(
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

export function scopedSubdirs(roots: ResourceScanRoots, subdir: string): SkillRoot[] {
  const dirs: SkillRoot[] = [
    { dir: path.join(roots.userAgentDir, subdir), scope: 'user', source: 'user-global' },
  ]
  if (roots.workspacePath && roots.projectTrusted === true) {
    dirs.push({
      dir: path.join(roots.workspacePath, '.pi', subdir),
      scope: 'project',
      source: 'project-local',
    })
  }
  return dirs
}
