import { z } from 'zod'

export const MAX_IPC_LINE_BYTES = 2 * 1024 * 1024
export const PTY_MAX_GLOBAL_SESSIONS = 16
export const PTY_EXIT_RETAIN_MS = 60_000
export const PTY_MAX_RETAINED_SESSIONS = 32

export const ptyIdSchema = z.string().regex(/^[0-9a-f-]{8,64}$/i)
export const attachIdSchema = z.number().int().positive()

export const ptyInfoSchema = z.object({
  id: ptyIdSchema,
  cwd: z.string().min(1),
  cols: z.number().int().min(1).max(500),
  rows: z.number().int().min(1).max(500),
  createdAt: z.number().int().nonnegative(),
  alive: z.boolean(),
  exitCode: z.number().int().nullable(),
})
export type PtyInfo = z.infer<typeof ptyInfoSchema>

export interface PtyAttachment {
  readonly ptyId: string
  readonly scrollback: string
  readonly alive: boolean
  readonly exitCode: number | null
  write(data: string): void
  resize(cols: number, rows: number): void
  pause(): void
  resume(): void
  onData(listener: (data: string) => void): () => void
  onExit(listener: (code: number) => void): () => void
  detach(): void
}

export interface PtyCreateOptions {
  readonly cwd: string
  readonly cols: number
  readonly rows: number
}

export interface PtyBroker {
  list(): Promise<PtyInfo[]>
  create(options: PtyCreateOptions): Promise<PtyInfo>
  attach(ptyId: string): Promise<PtyAttachment | null>
  kill(ptyId: string): Promise<boolean>
  disconnect(): Promise<void>
}

export class PtyLimitError extends Error {
  constructor(message = 'Maximum concurrent PTY sessions reached') {
    super(message)
    this.name = 'PtyLimitError'
  }
}

export const ptyHostRequestSchema = z.discriminatedUnion('type', [
  z.object({ id: z.number().int().positive(), type: z.literal('ping') }).strict(),
  z.object({ id: z.number().int().positive(), type: z.literal('list') }).strict(),
  z
    .object({
      id: z.number().int().positive(),
      type: z.literal('create'),
      cwd: z.string().min(1).max(4096),
      cols: z.number().int().min(1).max(500),
      rows: z.number().int().min(1).max(500),
    })
    .strict(),
  z
    .object({
      id: z.number().int().positive(),
      type: z.literal('attach'),
      ptyId: ptyIdSchema,
      attachId: attachIdSchema,
    })
    .strict(),
  z
    .object({
      id: z.number().int().positive(),
      type: z.literal('detach'),
      attachId: attachIdSchema,
    })
    .strict(),
  z
    .object({
      id: z.number().int().positive(),
      type: z.literal('pause'),
      attachId: attachIdSchema,
    })
    .strict(),
  z
    .object({
      id: z.number().int().positive(),
      type: z.literal('resume'),
      attachId: attachIdSchema,
    })
    .strict(),
  z
    .object({
      id: z.number().int().positive(),
      type: z.literal('write'),
      attachId: attachIdSchema,
      data: z.string().max(65_536),
    })
    .strict(),
  z
    .object({
      id: z.number().int().positive(),
      type: z.literal('resize'),
      attachId: attachIdSchema,
      cols: z.number().int().min(1).max(500),
      rows: z.number().int().min(1).max(500),
    })
    .strict(),
  z
    .object({ id: z.number().int().positive(), type: z.literal('kill'), ptyId: ptyIdSchema })
    .strict(),
])
export type PtyHostRequest = z.infer<typeof ptyHostRequestSchema>

export const ptyHostResponseSchema = z.union([
  z
    .object({
      type: z.literal('res'),
      id: z.number().int().positive(),
      ok: z.literal(true),
      data: z.unknown(),
    })
    .strict(),
  z
    .object({
      type: z.literal('res'),
      id: z.number().int().positive(),
      ok: z.literal(false),
      code: z.string().min(1),
      error: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal('data'),
      attachId: attachIdSchema,
      ptyId: ptyIdSchema,
      data: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal('exit'),
      attachId: attachIdSchema,
      ptyId: ptyIdSchema,
      code: z.number().int(),
    })
    .strict(),
])
export type PtyHostFrame = z.infer<typeof ptyHostResponseSchema>
