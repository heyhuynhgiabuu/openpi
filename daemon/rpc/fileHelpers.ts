import fs from 'node:fs'
import path from 'node:path'
import type { ListDirectoryResult } from '../../src/lib/ipc'
import { isGitMetadataPath } from '../../electron/ipc/fileGuards'
import { canonicalizeLocalPath, checkProtectedPath } from '../../electron/services/protectedPaths'
import { isPathInside } from '../hostConfig'
import { RpcError } from './types'

function isMcpConfigRel(target: string, root: string): boolean {
  const rel = path
    .relative(path.resolve(root), path.resolve(target))
    .replace(/\\/g, '/')
    .toLowerCase()
  return rel === '.pi/mcp.json' || rel.endsWith('/.pi/mcp.json')
}

export function isRemoteReadBlocked(fullPath: string, cwd: string): boolean {
  const violation = checkProtectedPath(fullPath, cwd)
  if (violation && (violation.level === 'hard' || violation.level === 'scope')) return true
  if (isMcpConfigRel(fullPath, cwd)) return true
  const canonicalPath = canonicalizeLocalPath(path.resolve(fullPath))
  const canonicalCwd = canonicalizeLocalPath(path.resolve(cwd))
  return isMcpConfigRel(canonicalPath, canonicalCwd)
}

export function assertRemoteReadAllowed(fullPath: string, cwd: string): void {
  if (isRemoteReadBlocked(fullPath, cwd)) {
    throw new RpcError(403, 'protected_path', 'Refusing to read protected path')
  }
}

export function lstatExists(targetPath: string): boolean {
  try {
    fs.lstatSync(targetPath)
    return true
  } catch {
    return false
  }
}

export function assertPathUnprotected(fullPath: string, cwd: string, action: string): void {
  const violation = checkProtectedPath(fullPath, cwd)
  if (violation) {
    throw new RpcError(
      403,
      violation.level === 'soft' ? 'confirmation_required' : 'protected_path',
      `Refusing to ${action} protected path: ${violation.reason}`
    )
  }
}

export function isPiConfigDirPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').toLowerCase()
  return /(?:^|\/)\.pi(?:\/|$)/.test(normalized)
}

export function assertDirTreeSafe(dirPath: string, cwd: string, action: 'copy' | 'rename'): void {
  const stack = [dirPath]
  while (stack.length > 0) {
    const dir = stack.pop() ?? dirPath
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        throw new RpcError(403, 'forbidden_path', `Refusing to ${action} symlinks`)
      }
      const childRel = path.relative(cwd, child)
      if (isGitMetadataPath(childRel) || isPiConfigDirPath(childRel)) {
        throw new RpcError(403, 'protected_path', `Refusing to ${action} protected metadata`)
      }
      assertPathUnprotected(child, cwd, action)
      if (entry.isDirectory()) stack.push(child)
    }
  }
}

export function listWorkspaceDirectory(cwd: string, relPath: string): ListDirectoryResult {
  const full = path.resolve(cwd, relPath)
  if (!isPathInside(cwd, full)) return []
  try {
    const realRoot = fs.realpathSync(cwd)
    const realFull = fs.realpathSync(full)
    if (!isPathInside(realRoot, realFull)) return []
    const entries: ListDirectoryResult = []
    for (const entry of fs.readdirSync(realFull, { withFileTypes: true })) {
      const entryPath = path.join(realFull, entry.name)
      if (entry.isDirectory()) {
        entries.push({
          name: entry.name,
          path: path.join(relPath, entry.name),
          isDirectory: true,
        })
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        entries.push({
          name: entry.name,
          path: path.join(relPath, entry.name),
          isDirectory: false,
        })
      } else if (entry.isSymbolicLink()) {
        const target = fs.realpathSync(entryPath)
        if (!isPathInside(realRoot, target)) continue
        const stat = fs.statSync(target)
        if (stat.isDirectory() || (stat.isFile() && entry.name.endsWith('.md'))) {
          entries.push({
            name: entry.name,
            path: path.join(relPath, entry.name),
            isDirectory: stat.isDirectory(),
          })
        }
      }
    }
    return entries
  } catch {
    return []
  }
}
