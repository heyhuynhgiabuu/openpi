import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import type { SessionIndexStore } from '../../server/session/sessionIndex'
import {
  buildDevPreviewUrl,
  DEV_PREVIEW_SLUG_RE,
  isDevPreviewPortBlocked,
  MAX_DEV_PREVIEW_PORT,
  MIN_DEV_PREVIEW_PORT,
  type DevPreviewRuntimeInfo,
  type DevPreviewStore,
} from '../devPreviewStore'
import { resolveAuthorizedCwd } from './authorizedCwd'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

const emptyObjectSchema = z.object({}).strict()

const registerDevPreviewSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(DEV_PREVIEW_SLUG_RE, 'Slug must be 1-32 lowercase letters, digits, or hyphens'),
    port: z.number().int().min(MIN_DEV_PREVIEW_PORT).max(MAX_DEV_PREVIEW_PORT),
    label: z.string().trim().min(1).max(64).optional(),
    cwd: z.string().trim().min(1).optional(),
  })
  .strict()

const removeDevPreviewSchema = z
  .object({
    slug: z.string().trim().toLowerCase().regex(DEV_PREVIEW_SLUG_RE, 'Invalid preview slug'),
  })
  .strict()

export interface DevPreviewRpcDeps {
  readonly store: DevPreviewStore
  readonly dataDir: string
  readonly sessionIndex: SessionIndexStore
  readonly getDb: () => SqliteDatabase | undefined
  readonly getBlockedPorts: () => ReadonlySet<number>
  readonly getRuntimeInfo: () => DevPreviewRuntimeInfo
}

export function buildDevPreviewRpcMethods(
  deps: DevPreviewRpcDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const formatItem = (row: {
    readonly slug: string
    readonly port: number
    readonly label: string
    readonly cwd: string | null
    readonly createdAt: string
  }) => {
    const runtime = deps.getRuntimeInfo()
    return {
      slug: row.slug,
      port: row.port,
      label: row.label,
      cwd: row.cwd,
      createdAt: row.createdAt,
      url: buildDevPreviewUrl(row.slug, runtime),
    }
  }

  return [
    [
      'devPreview.list',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: emptyObjectSchema,
        handler: async () => {
          const runtime = deps.getRuntimeInfo()
          const rows = await deps.store.list()
          return {
            enabled: runtime.enabled,
            baseDomain: runtime.baseDomain,
            previewPort: runtime.previewPort,
            items: rows.map(formatItem),
          }
        },
      }),
    ],
    [
      'devPreview.register',
      defineRpcMethod({
        access: 'mutate',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: registerDevPreviewSchema,
        handler: async ({ slug, port, label, cwd }) => {
          if (isDevPreviewPortBlocked(port, deps.getBlockedPorts())) {
            throw new RpcError(
              400,
              'blocked_port',
              `Port ${port} is reserved or outside the allowed dev preview range.`
            )
          }
          const authorizedCwd = cwd
            ? (
                await resolveAuthorizedCwd(
                  { dataDir: deps.dataDir, sessionIndex: deps.sessionIndex, db: deps.getDb() },
                  cwd
                )
              ).cwd
            : null
          const result = await deps.store.upsert({
            slug,
            port,
            label,
            cwd: authorizedCwd,
          })
          if (!result.ok) {
            throw new RpcError(
              409,
              'preview_limit_reached',
              'Maximum number of registered dev previews reached. Remove one before adding another.'
            )
          }
          return formatItem(result.entry)
        },
      }),
    ],
    [
      'devPreview.remove',
      defineRpcMethod({
        access: 'mutate',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: removeDevPreviewSchema,
        handler: async ({ slug }) => ({ ok: await deps.store.remove(slug), slug }),
      }),
    ],
  ]
}
