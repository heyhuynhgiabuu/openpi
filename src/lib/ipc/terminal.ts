import { z } from 'zod'

// ─── PTY schemas ────────────────────────────────────────────────────────────

export const ptyCreateSchema = z.object({
  cwd: z.string(),
  cols: z.number().int().min(1).max(512),
  rows: z.number().int().min(1).max(256),
})
export type PtyCreate = z.infer<typeof ptyCreateSchema>

export const ptyWriteSchema = z.object({
  id: z.string(),
  data: z.string(),
})
export type PtyWrite = z.infer<typeof ptyWriteSchema>

export const ptyResizeSchema = z.object({
  id: z.string(),
  cols: z.number().int().min(1).max(512),
  rows: z.number().int().min(1).max(256),
})
export type PtyResize = z.infer<typeof ptyResizeSchema>

export const ptyCloseSchema = z.object({ id: z.string() })
export type PtyClose = z.infer<typeof ptyCloseSchema>

// PTY event payloads (main → renderer)
export const ptyDataSchema = z.object({ id: z.string(), data: z.string() })
export type PtyData = z.infer<typeof ptyDataSchema>

export const ptyExitSchema = z.object({
  id: z.string(),
  code: z.number(),
  disconnected: z.boolean().optional(),
})
export type PtyExit = z.infer<typeof ptyExitSchema>

// ─── Output log ─────────────────────────────────────────────────────────────

export const outputLineSchema = z.object({
  level: z.enum(['info', 'warn', 'error']),
  text: z.string(),
  ts: z.number(),
})
export type OutputLine = z.infer<typeof outputLineSchema>
