import { z } from 'zod'
import {
  devPreviewItemSchema,
  devPreviewListResultSchema,
  type OpenPiDevPreviewAPI,
} from '../ipc/devPreview'
import type { DaemonClient } from './daemonClient'

const removeDevPreviewResultSchema = z.object({
  ok: z.boolean(),
  slug: z.string(),
})

export function createWebDevPreviewMethods(client: DaemonClient): {
  devPreview: OpenPiDevPreviewAPI
} {
  return {
    devPreview: {
      list: async () => devPreviewListResultSchema.parse(await client.rpc('devPreview.list', {})),
      register: async (input) =>
        devPreviewItemSchema.parse(await client.rpc('devPreview.register', { ...input })),
      remove: async (slug) =>
        removeDevPreviewResultSchema.parse(await client.rpc('devPreview.remove', { slug })),
    },
  }
}
