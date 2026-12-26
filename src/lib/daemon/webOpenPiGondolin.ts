import { z } from 'zod'
import {
  gondolinSecretMetaSchema,
  gondolinStatusSchema,
  type GondolinSecretInput,
  type OpenPiGondolinAPI,
} from '../ipc/gondolin'
import type { DaemonClient } from './daemonClient'

const deleteResultSchema = z.object({ deleted: z.boolean() })

export function createWebGondolinMethods(client: DaemonClient): { gondolin: OpenPiGondolinAPI } {
  return {
    gondolin: {
      getStatus: () => client.rpc('gondolin.status', {}, gondolinStatusSchema),
      listSecrets: () => client.rpc('gondolin.listSecrets', {}, z.array(gondolinSecretMetaSchema)),
      setSecret: (input: GondolinSecretInput) =>
        client.rpc(
          'gondolin.setSecret',
          { name: input.name, hosts: [...input.hosts], value: input.value },
          gondolinSecretMetaSchema
        ),
      deleteSecret: (name: string) =>
        client.rpc('gondolin.deleteSecret', { name }, deleteResultSchema),
    },
  }
}
