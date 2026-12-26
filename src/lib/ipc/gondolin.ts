import { z } from 'zod'

export const gondolinStatusSchema = z.object({
  supported: z.boolean(),
  vmm: z.enum(['krun', 'qemu', 'none']),
  assetsReady: z.boolean(),
  platform: z.string(),
  arch: z.string(),
  reason: z.string().optional(),
})
export type GondolinStatus = z.infer<typeof gondolinStatusSchema>

export const gondolinSecretMetaSchema = z.object({
  name: z.string().min(1),
  hosts: z.array(z.string().min(1)),
  updatedAt: z.number(),
})
export type GondolinSecretMeta = z.infer<typeof gondolinSecretMetaSchema>

export interface GondolinSecretInput {
  readonly name: string
  readonly hosts: readonly string[]
  readonly value: string
}

export interface OpenPiGondolinAPI {
  getStatus(): Promise<GondolinStatus>
  listSecrets(): Promise<GondolinSecretMeta[]>
  setSecret(input: GondolinSecretInput): Promise<GondolinSecretMeta>
  deleteSecret(name: string): Promise<{ deleted: boolean }>
}
