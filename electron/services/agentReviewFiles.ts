/**
 * File access for agent review snapshots — Electron main process only.
 *
 * Every path is resolved against the workspace root and rejected when it
 * escapes, so review can never be pointed at an arbitrary file.
 */
import fs from 'node:fs'
import path from 'node:path'
import { checkProtectedPath } from './protectedPaths'
import {
  readWorkspaceBytes,
  resolveWorkspacePath as resolveContainedPath,
  writeWorkspaceFile,
} from './workspacePath'

const MAX_REVIEW_FILE_BYTES = 500_000

export type Snapshot = {
  cwd: string
  relPath: string
  fullPath: string
  beforeContent: string | null
  skipped?: string
}

export function safeResolveWorkspacePath(
  cwd: string,
  candidate: string
): { relPath: string; fullPath: string } | null {
  const raw = candidate.trim()
  if (!raw || raw === '.' || raw.includes('\0')) return null
  const resolvedCwd = path.resolve(cwd)
  let fullPath: string
  try {
    // Same containment authority as file IPC: lexical escapes and symlinked
    // paths are refused, so a review can never point outside the workspace.
    fullPath = resolveContainedPath(resolvedCwd, raw, 'review')
  } catch {
    return null
  }
  const relPath = path.relative(resolvedCwd, fullPath).split(path.sep).join('/')
  if (!relPath || relPath.startsWith('..')) return null
  return { relPath, fullPath }
}

export function resolveWorkspacePath(cwd: string, relPath: string): string {
  const resolved = safeResolveWorkspacePath(cwd, relPath)
  if (!resolved) throw new Error(`Invalid review path: ${relPath}`)
  return resolved.fullPath
}

export function readSnapshot(cwd: string, relPath: string, fullPath: string): Snapshot {
  const current = readCurrentText(fullPath, cwd)
  return {
    cwd,
    relPath,
    fullPath,
    beforeContent: current.content,
    skipped: current.skipped,
  }
}

export interface CurrentText {
  content: string | null
  /** Set when the file exists but review cannot read it (binary, too large, not a file). */
  skipped?: string
}

export function readCurrentText(fullPath: string, workspaceRoot: string): CurrentText {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(fullPath)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { content: null }
    }
    return { content: null, skipped: 'Review could not read this file' }
  }
  if (!stat.isFile()) return { content: null, skipped: 'Review supports files only' }
  if (stat.size > MAX_REVIEW_FILE_BYTES) {
    return { content: null, skipped: 'Review skipped a large file' }
  }

  try {
    const buffer = readWorkspaceBytes(fullPath, workspaceRoot)
    if (buffer.byteLength > MAX_REVIEW_FILE_BYTES) {
      return { content: null, skipped: 'Review skipped a large file' }
    }
    if (buffer.includes(0)) return { content: null, skipped: 'Review skipped a binary file' }
    return { content: buffer.toString('utf-8') }
  } catch {
    return { content: null, skipped: 'Review could not read this file' }
  }
}

function assertReviewPathUnprotected(fullPath: string, workspaceRoot: string): void {
  const violation = checkProtectedPath(fullPath, workspaceRoot)
  if (violation) {
    throw new Error(`Refusing to revert protected path: ${violation.reason}`)
  }
}

export function writeReviewedWorkspaceFile(cwd: string, relPath: string, content: string): void {
  const fullPath = resolveWorkspacePath(cwd, relPath)
  assertReviewPathUnprotected(fullPath, cwd)
  fs.mkdirSync(path.dirname(fullPath), { recursive: true })
  writeWorkspaceFile(fullPath, content, cwd)
}

export function removeReviewedWorkspaceFile(cwd: string, relPath: string): void {
  const fullPath = resolveWorkspacePath(cwd, relPath)
  assertReviewPathUnprotected(fullPath, cwd)
  if (!fs.existsSync(fullPath)) return
  const stat = fs.lstatSync(fullPath)
  if (!stat.isFile()) throw new Error(`Refusing to remove non-file review path: ${relPath}`)
  fs.unlinkSync(fullPath)
}
