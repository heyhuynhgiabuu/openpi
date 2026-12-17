import { z } from 'zod'

// ─── File tree schema ──────────────────────────────────────────────────

/** Recursive type — validated with z.lazy() */
export type FileTreeNode = {
  name: string
  /** Path relative to workspace root */
  path: string
  isDir: boolean
  /** Git status indicator: M=modified, A=added, D=deleted, R=renamed */
  changeType?: 'M' | 'A' | 'D' | 'R'
  children?: FileTreeNode[]
}

export const fileTreeNodeSchema: z.ZodType<FileTreeNode> = z.lazy(() =>
  z.object({
    name: z.string(),
    path: z.string(),
    isDir: z.boolean(),
    changeType: z.enum(['M', 'A', 'D', 'R']).optional(),
    children: z.array(fileTreeNodeSchema).optional(),
  })
)

export const fileTreeResultSchema = z.object({
  rootName: z.string(),
  children: z.array(fileTreeNodeSchema),
})
export type FileTreeResult = z.infer<typeof fileTreeResultSchema>

// ─── File content ───────────────────────────────────────────────────────────

export const readFileRequestSchema = z.object({
  /** Path relative to workspace cwd — validated against cwd in Electron main */
  path: z.string().min(1),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type ReadFileRequest = z.infer<typeof readFileRequestSchema>

export const writeFileRequestSchema = z.object({
  /** Path relative to workspace cwd — validated against cwd in Electron main */
  path: z.string().min(1),
  content: z.string(),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type WriteFileRequest = z.infer<typeof writeFileRequestSchema>

export const deleteFileRequestSchema = z.object({
  /** Path relative to workspace cwd — validated against cwd in Electron main */
  path: z.string().min(1),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type DeleteFileRequest = z.infer<typeof deleteFileRequestSchema>

export const renameFileRequestSchema = z.object({
  /** Path relative to workspace cwd */
  path: z.string().min(1),
  newName: z.string().min(1).max(255),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type RenameFileRequest = z.infer<typeof renameFileRequestSchema>

export const copyFileRequestSchema = z.object({
  /** Source path relative to workspace cwd */
  path: z.string().min(1),
  /**
   * Target path relative to workspace cwd. If absent, the file is
   * copied to its sibling with a "-copy" suffix.
   */
  target: z.string().min(1).optional(),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type CopyFileRequest = z.infer<typeof copyFileRequestSchema>

export const deleteFileResultSchema = z.object({
  trashed: z.boolean(),
})
export type DeleteFileResult = z.infer<typeof deleteFileResultSchema>

export const fileContentSchema = z.object({
  content: z.string(),
  /** Byte size of the file */
  size: z.number(),
  /** True when file was larger than the read limit and content was cut */
  truncated: z.boolean(),
})
export type FileContent = z.infer<typeof fileContentSchema>

// ─── Format file (Biome) ───────────────────────────────────────────────────────

export const formatFileRequestSchema = z.object({
  /** Path relative to workspace cwd */
  path: z.string().min(1),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type FormatFileRequest = z.infer<typeof formatFileRequestSchema>

export const revealFileRequestSchema = z.object({
  /** Path relative to workspace cwd (or '.' for workspace root) */
  path: z.string().min(1),
  /** Optional workspace cwd override; ignored in favor of authoritative active cwd */
  cwd: z.string().optional(),
})
export type RevealFileRequest = z.infer<typeof revealFileRequestSchema>

// ─── fff file search & grep ─────────────────────────────────────────────────

export const fffFileSearchRequestSchema = z.object({
  query: z.string(),
  pageSize: z.number().int().positive().max(1000).optional(),
  cwd: z.string().min(1),
})
export type FffFileSearchRequest = z.infer<typeof fffFileSearchRequestSchema>

export const fffFileResultSchema = z.object({
  relativePath: z.string(),
  fileName: z.string(),
  dir: z.string(),
})
export type FffFileResult = z.infer<typeof fffFileResultSchema>

export const fffGrepRequestSchema = z.object({
  query: z.string(),
  mode: z.enum(['plain', 'regex', 'fuzzy']).optional(),
  smartCase: z.boolean().optional(),
  maxMatchesPerFile: z.number().int().positive().max(50).optional(),
  timeBudgetMs: z.number().int().positive().max(10_000).optional(),
  cwd: z.string().min(1),
})
export type FffGrepRequest = z.infer<typeof fffGrepRequestSchema>

export const fffGrepMatchSchema = z.object({
  relativePath: z.string(),
  fileName: z.string(),
  lineNumber: z.number(),
  lineContent: z.string(),
  /** Inclusive [start, end] character indices within `lineContent`, for the renderer's highlighter */
  matchRanges: z.array(z.tuple([z.number(), z.number()])),
})
export type FffGrepMatch = z.infer<typeof fffGrepMatchSchema>

// ─── Directory listing ─────────────────────────────────────────────────────

export const listDirectoryRequestSchema = z.object({
  /** Path relative to workspace cwd */
  path: z.string().min(1),
})
export type ListDirectoryRequest = z.infer<typeof listDirectoryRequestSchema>

export const directoryEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  isDirectory: z.boolean(),
})
export type DirectoryEntry = z.infer<typeof directoryEntrySchema>
export const listDirectoryResultSchema = z.array(directoryEntrySchema)
export type ListDirectoryResult = z.infer<typeof listDirectoryResultSchema>

// ─── Sandboxed HTML preview ────────────────────────────────────────────────

export const HTML_PREVIEW_MAX_BYTES = 2 * 1024 * 1024

export const setHtmlPreviewRequestSchema = z.object({
  html: z.string().max(HTML_PREVIEW_MAX_BYTES),
  previousToken: z.string().uuid().optional(),
})
export type SetHtmlPreviewRequest = z.infer<typeof setHtmlPreviewRequestSchema>

export const setHtmlPreviewResultSchema = z.object({
  token: z.string().uuid(),
  url: z.string().min(1),
})
export type SetHtmlPreviewResult = z.infer<typeof setHtmlPreviewResultSchema>

export const disposeHtmlPreviewRequestSchema = z.object({
  token: z.string().uuid(),
})
export type DisposeHtmlPreviewRequest = z.infer<typeof disposeHtmlPreviewRequestSchema>
