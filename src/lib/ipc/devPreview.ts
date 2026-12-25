import { z } from 'zod'

export const devPreviewSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/)

export const devPreviewItemSchema = z.object({
  slug: devPreviewSlugSchema,
  port: z.number().int().min(1024).max(65535),
  label: z.string(),
  cwd: z.string().nullable(),
  createdAt: z.string(),
  url: z.string().nullable(),
})
export type DevPreviewItem = z.infer<typeof devPreviewItemSchema>

export const devPreviewListResultSchema = z.object({
  enabled: z.boolean(),
  baseDomain: z.string().nullable(),
  previewPort: z.number().int().nullable(),
  items: z.array(devPreviewItemSchema),
})
export type DevPreviewListResult = z.infer<typeof devPreviewListResultSchema>

export interface RegisterDevPreviewInput {
  readonly slug: string
  readonly port: number
  readonly label?: string
  readonly cwd?: string
}

export interface OpenPiDevPreviewAPI {
  list(): Promise<DevPreviewListResult>
  register(input: RegisterDevPreviewInput): Promise<DevPreviewItem>
  remove(slug: string): Promise<{ ok: boolean; slug: string }>
}
