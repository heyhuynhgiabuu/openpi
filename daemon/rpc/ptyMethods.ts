import { z } from 'zod'
import { ptyIdSchema, PtyLimitError, type PtyBroker } from '../ptyHostProtocol'
import {
  resolveAuthorizedCwd,
  resolveAuthorizedCwdOrNull,
  type AuthorizedCwdDeps,
} from './authorizedCwd'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

export interface PtyRpcDeps {
  readonly getCwdDeps: () => AuthorizedCwdDeps
  readonly broker: PtyBroker
}

const createSchema = z
  .object({
    cwd: z.string().min(1).max(4096),
    cols: z.number().int().min(1).max(500),
    rows: z.number().int().min(1).max(500),
  })
  .strict()

const killSchema = z.object({ ptyId: ptyIdSchema }).strict()

/**
 * Registers persistent PTY management RPCs. All methods use `access: 'mutate'` so
 * `viewer` devices and `controlEnabled: false` hosts fail closed with 403.
 */
export function buildPtyRpcMethods(deps: PtyRpcDeps): ReadonlyArray<[string, RpcMethodSpec]> {
  const mutate = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({
      access: 'mutate',
      maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
      schema,
      handler,
    })

  return [
    [
      'pty.list',
      mutate(z.object({}).strict(), async () => {
        const cwdDeps = deps.getCwdDeps()
        const all = await deps.broker.list()
        const visible = []
        for (const info of all) {
          if (await resolveAuthorizedCwdOrNull(cwdDeps, info.cwd)) visible.push(info)
        }
        return visible
      }),
    ],
    [
      'pty.create',
      mutate(createSchema, async ({ cwd: rawCwd, cols, rows }) => {
        const authz = await resolveAuthorizedCwd(deps.getCwdDeps(), rawCwd)
        try {
          return await deps.broker.create({ cwd: authz.cwd, cols, rows })
        } catch (err) {
          if (err instanceof PtyLimitError) {
            throw new RpcError(429, 'pty_limit', err.message)
          }
          throw new RpcError(500, 'pty_create_failed', 'Failed to start terminal shell')
        }
      }),
    ],
    [
      'pty.kill',
      mutate(killSchema, async ({ ptyId }) => {
        const found = (await deps.broker.list()).find((item) => item.id === ptyId)
        if (!found) return { killed: false }
        if (!(await resolveAuthorizedCwdOrNull(deps.getCwdDeps(), found.cwd))) {
          throw new RpcError(403, 'workspace_not_allowed', 'Workspace is not authorized')
        }
        return { killed: await deps.broker.kill(ptyId) }
      }),
    ],
  ]
}
