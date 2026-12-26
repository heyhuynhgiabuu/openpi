import { z } from 'zod'
import { probeGondolinStatus, type GondolinStatus } from '../../server/pi/durable/gondolinPool'
import type { GondolinSecretStore } from '../../server/services/gondolinSecretStore'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

export interface GondolinRpcDeps {
  readonly secretStore: GondolinSecretStore
  readonly probeStatus?: () => Promise<GondolinStatus>
  readonly onAudit?: (line: string) => void
}

const setSecretSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    hosts: z.array(z.string().trim().min(1).max(255)).min(1).max(16),
    value: z.string().min(1).max(16_384),
  })
  .strict()

const deleteSecretSchema = z.object({ name: z.string().trim().min(1).max(64) }).strict()

export function buildGondolinRpcMethods(
  deps: GondolinRpcDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const probe = deps.probeStatus ?? (() => probeGondolinStatus())
  return [
    [
      'gondolin.status',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: z.object({}).strict(),
        handler: () => probe(),
      }),
    ],
    [
      'gondolin.listSecrets',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: z.object({}).strict(),
        handler: () => deps.secretStore.listSecrets(),
      }),
    ],
    [
      'gondolin.setSecret',
      defineRpcMethod({
        access: 'admin',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: setSecretSchema,
        handler: async (input, ctx) => {
          try {
            const meta = await deps.secretStore.setSecret(input)
            deps.onAudit?.(
              `[gondolin] secret "${meta.name}" updated for [${meta.hosts.join(', ')}] by device ${ctx.deviceId}`
            )
            return meta
          } catch (error) {
            throw new RpcError(
              400,
              'invalid_gondolin_secret',
              error instanceof Error ? error.message : 'Invalid Gondolin secret'
            )
          }
        },
      }),
    ],
    [
      'gondolin.deleteSecret',
      defineRpcMethod({
        access: 'admin',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: deleteSecretSchema,
        handler: async ({ name }, ctx) => {
          const deleted = await deps.secretStore.deleteSecret(name)
          if (deleted) {
            deps.onAudit?.(`[gondolin] secret "${name}" deleted by device ${ctx.deviceId}`)
          }
          return { deleted }
        },
      }),
    ],
  ]
}
