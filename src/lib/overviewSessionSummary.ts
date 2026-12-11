import type { Message, ToolCard } from '../types/session'
import {
  collectOverviewLinksFromLines,
  isExcludedPiArtifact,
  isUnderPiArtifacts,
  normalizeOverviewPath,
  type OverviewLinkItem,
  scanOverviewMessageText,
  upsertOrdered,
} from './overviewSessionParsers'

export type { OverviewLinkItem }

export type OverviewArtifactKind = 'html' | 'markdown' | 'image' | 'file'

export interface OverviewArtifactItem {
  key: string
  name: string
  displayPath: string
  workspacePath: string | null
  kind: OverviewArtifactKind
}

export interface OverviewModifiedFileItem {
  key: string
  name: string
  displayPath: string
  workspacePath: string | null
  action: 'write' | 'edit'
}

export interface OverviewUploadItem {
  key: string
  name: string
  displayPath: string
  workspacePath: string | null
}

export interface OverviewSkillItem {
  name: string
  location: string | null
  workspacePath: string | null
}

export interface OverviewSessionSummary {
  artifacts: OverviewArtifactItem[]
  modifiedFiles: OverviewModifiedFileItem[]
  uploads: OverviewUploadItem[]
  skillsUsed: OverviewSkillItem[]
  links: OverviewLinkItem[]
}

const HTML_EXTS = new Set(['html', 'htm'])
const MARKDOWN_EXTS = new Set(['md', 'mdx'])
const IMAGE_EXTS = new Set(['svg', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'])

function classifyArtifactKind(normalized: string): OverviewArtifactKind | null {
  if (isExcludedPiArtifact(normalized)) return null
  const ext = normalized.split('.').pop()?.toLowerCase() ?? ''
  if (HTML_EXTS.has(ext)) return 'html'
  if (MARKDOWN_EXTS.has(ext)) return 'markdown'
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (isUnderPiArtifacts(normalized)) return 'file'
  return null
}

function readCardPath(card: ToolCard): string | null {
  const raw = card.args.path ?? card.args.file_path
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : null
}

export function deriveOverviewSessionSummary(
  messages: readonly Message[],
  cwd: string
): OverviewSessionSummary {
  const artifacts = new Map<string, OverviewArtifactItem>()
  const modifiedFiles = new Map<string, OverviewModifiedFileItem>()
  const uploads = new Map<string, OverviewUploadItem>()
  const skillsUsed = new Map<string, OverviewSkillItem>()
  const links = new Map<string, OverviewLinkItem>()

  for (const msg of messages) {
    if (msg.role === 'user') {
      const scanned = scanOverviewMessageText(msg.text)
      for (const rawPath of scanned.filePaths) {
        const norm = normalizeOverviewPath(rawPath, cwd)
        if (!norm) continue
        upsertOrdered(uploads, norm.displayPath, {
          key: norm.displayPath,
          name: norm.name,
          displayPath: norm.displayPath,
          workspacePath: norm.workspacePath,
        })
      }
      for (const skill of scanned.skills) {
        if (!skill.name) continue
        const normLoc = skill.location ? normalizeOverviewPath(skill.location, cwd) : null
        upsertOrdered(skillsUsed, skill.name, {
          name: skill.name,
          location: normLoc?.displayPath ?? skill.location,
          workspacePath: normLoc?.workspacePath ?? null,
        })
      }
      collectOverviewLinksFromLines(scanned.proseLines, links)
      continue
    }

    if (msg.role !== 'assistant') continue

    if (msg.text.includes('http://') || msg.text.includes('https://')) {
      collectOverviewLinksFromLines(scanOverviewMessageText(msg.text).proseLines, links)
    }

    for (const card of msg.toolCards) {
      if (card.isError) continue
      const rawPath = readCardPath(card)
      if (!rawPath) continue
      const norm = normalizeOverviewPath(rawPath, cwd)
      if (!norm) continue

      if (card.toolName === 'write' || card.toolName === 'edit') {
        const artifactKind = classifyArtifactKind(norm.displayPath)
        if (artifactKind !== null) {
          upsertOrdered(artifacts, norm.displayPath, {
            key: norm.displayPath,
            name: norm.name,
            displayPath: norm.displayPath,
            workspacePath: norm.workspacePath,
            kind: artifactKind,
          })
        }
        if (!isUnderPiArtifacts(norm.displayPath)) {
          upsertOrdered(modifiedFiles, norm.displayPath, {
            key: norm.displayPath,
            name: norm.name,
            displayPath: norm.displayPath,
            workspacePath: norm.workspacePath,
            action: card.toolName,
          })
        }
      } else if (card.toolName === 'read' && norm.displayPath.endsWith('/SKILL.md')) {
        const segments = norm.displayPath.split('/').filter(Boolean)
        const skillName = segments.length >= 2 ? segments[segments.length - 2] : undefined
        if (skillName) {
          upsertOrdered(skillsUsed, skillName, {
            name: skillName,
            location: norm.displayPath,
            workspacePath: norm.workspacePath,
          })
        }
      }
    }
  }

  return {
    artifacts: [...artifacts.values()].reverse(),
    modifiedFiles: [...modifiedFiles.values()].reverse(),
    uploads: [...uploads.values()].reverse(),
    skillsUsed: [...skillsUsed.values()].reverse(),
    links: [...links.values()].reverse(),
  }
}
