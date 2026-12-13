/**
 * Scans `.pi/artifacts/` (top level plus one subfolder level) for markdown files
 * carrying an `openpi:` frontmatter marker (`plan` / `walkthrough`).
 */
import fs from 'node:fs'
import path from 'node:path'
import type { ArtifactDocument, ArtifactDocumentKind } from '../../src/lib/ipc'
import { parseFrontmatter } from '../pi/durable/frontmatter'

const MAX_FILES = 50
const MAX_READ_BYTES = 16 * 1024
const MAX_REL_PATH = 512
const MAX_TITLE = 200
const MAX_STATUS = 64

interface DocCandidate {
  absPath: string
  /** POSIX path relative to the artifacts dir (`plans/demo.md`). */
  relPath: string
  mtimeMs: number
}

/**
 * Entry names whose characters must never reach a rendered prompt — control
 * characters, backticks, and angle brackets are prompt-injection surface.
 */
// eslint-disable-next-line no-control-regex -- deliberately matching control characters to skip the file
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f`<>]/u

export function isSafeArtifactName(name: string): boolean {
  return !UNSAFE_NAME_CHARS.test(name)
}

function pushDirEntries(absDir: string, relPrefix: string, out: DocCandidate[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (out.length >= MAX_FILES) return
    // Unsafe names never become documents — they would be pasted into prompts.
    if (!isSafeArtifactName(entry.name)) continue
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
    if (entry.isFile() && /\.md$/i.test(entry.name)) {
      const absPath = path.join(absDir, entry.name)
      let stat: fs.Stats
      try {
        stat = fs.statSync(absPath)
      } catch {
        continue
      }
      out.push({ absPath, relPath: rel, mtimeMs: stat.mtimeMs })
    } else if (relPrefix === '' && entry.isDirectory()) {
      pushDirEntries(path.join(absDir, entry.name), entry.name, out)
    }
  }
}

function readHead(absPath: string): string | null {
  let fd: number
  try {
    fd = fs.openSync(absPath, 'r')
  } catch {
    return null
  }
  try {
    const buffer = Buffer.alloc(MAX_READ_BYTES)
    const bytes = fs.readSync(fd, buffer, 0, MAX_READ_BYTES, 0)
    return buffer.subarray(0, bytes).toString('utf-8')
  } catch {
    return null
  } finally {
    try {
      fs.closeSync(fd)
    } catch {}
  }
}

function documentKind(raw: string | undefined): ArtifactDocumentKind | null {
  return raw === 'plan' || raw === 'walkthrough' ? raw : null
}

function documentTitle(body: string, relPath: string): string {
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim()
  if (heading) return heading.slice(0, MAX_TITLE)
  const slug = relPath.split('/').pop()?.replace(/\.md$/i, '') ?? relPath
  return slug.slice(0, MAX_TITLE)
}

/**
 * Return the plan/walkthrough documents under `artifactsDir`, sorted newest first.
 * `relPath` is workspace-relative POSIX (`<relBase>/<sub>/<file>.md`).
 */
export function scanArtifactDocuments(artifactsDir: string, relBase: string): ArtifactDocument[] {
  const candidates: DocCandidate[] = []
  pushDirEntries(artifactsDir, '', candidates)
  const documents: ArtifactDocument[] = []
  for (const candidate of candidates) {
    const head = readHead(candidate.absPath)
    if (head === null) continue
    const { fields, body } = parseFrontmatter(head)
    const kind = documentKind(fields.openpi)
    if (!kind) continue
    const status = fields.status ?? null
    documents.push({
      kind,
      relPath: `${relBase}/${candidate.relPath}`.slice(0, MAX_REL_PATH),
      title: documentTitle(body, candidate.relPath),
      status: status ? status.slice(0, MAX_STATUS) : null,
      mtimeMs: candidate.mtimeMs,
    })
  }
  documents.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return documents
}
