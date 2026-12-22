import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import {
  acceptSshHostKeyRequestSchema,
  addRemoteWorkspaceRequestSchema,
  remoteTargetIdRequestSchema,
  saveRemoteTargetRequestSchema,
} from '../../src/lib/ipc'
import { hasControlChars } from '../cliFlags'
import { isPathInside } from '../hostConfig'
import type { DurableMainHost } from '../../electron/session/durableMainTypes'
import {
  acceptSshHostKeyOp,
  addRemoteWorkspaceOp,
  deleteRemoteTargetOp,
  forgetSshHostKeyOp,
  listRemoteTargetsOp,
  saveRemoteTargetOp,
  scanSshHostKeyOp,
  testSshTargetOp,
  type RemoteTargetOpsDeps,
} from '../../electron/session/remoteTargetService'
import type { RemoteTargetStore } from '../../electron/session/remoteTargetStore'
import { createRpcBuilders } from './configMethods'
import { RpcError, type RpcMethodSpec } from './types'

export interface RemoteTargetRpcDeps {
  readonly remoteTargetStore: RemoteTargetStore
  readonly host: Pick<DurableMainHost, 'evictRemoteTarget'>
  readonly onSessionIndexChanged: () => void
  readonly onAudit?: (line: string) => void
  readonly sshHomeDir?: string
}

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const strictSaveSchema = saveRemoteTargetRequestSchema.strict()
const strictIdSchema = remoteTargetIdRequestSchema
  .extend({ id: z.string().regex(SAFE_ID_RE, 'Invalid SSH target ID.') })
  .strict()
const strictAcceptSchema = acceptSshHostKeyRequestSchema
  .extend({
    id: z.string().regex(SAFE_ID_RE, 'Invalid SSH target ID.'),
    lines: z.array(z.string().min(1).max(4096)).min(1).max(16),
  })
  .strict()
const strictAddWorkspaceSchema = addRemoteWorkspaceRequestSchema
  .extend({ targetId: z.string().regex(SAFE_ID_RE, 'Invalid SSH target ID.') })
  .strict()

function expandLocalTilde(filePath: string, homeDir: string): string {
  if (filePath === '~') return homeDir
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return path.join(homeDir, filePath.slice(2))
  }
  return filePath
}

function assertAllowedIdentityFile(rawPath: string, homeDir: string): void {
  const sshDirRaw = path.join(homeDir, '.ssh')
  let sshDirCanonical: string
  try {
    const dirStat = fs.lstatSync(sshDirRaw)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new RpcError(403, 'forbidden_ssh_option', 'Host ~/.ssh directory is not accessible.')
    }
    sshDirCanonical = fs.realpathSync.native(sshDirRaw)
  } catch (err) {
    if (err instanceof RpcError) throw err
    throw new RpcError(403, 'forbidden_ssh_option', 'Host ~/.ssh directory is not accessible.')
  }
  const expanded = path.resolve(expandLocalTilde(rawPath, homeDir))
  let fileStat: fs.Stats
  let fileCanonical: string
  try {
    fileStat = fs.lstatSync(expanded)
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new RpcError(
        403,
        'forbidden_ssh_option',
        'identityFile must be a regular non-symlink file inside ~/.ssh.'
      )
    }
    fileCanonical = fs.realpathSync.native(expanded)
  } catch (err) {
    if (err instanceof RpcError) throw err
    throw new RpcError(
      403,
      'forbidden_ssh_option',
      'identityFile must be an existing regular file inside ~/.ssh.'
    )
  }
  if (!isPathInside(sshDirCanonical, fileCanonical)) {
    throw new RpcError(
      403,
      'forbidden_ssh_option',
      'identityFile must live inside the host ~/.ssh directory.'
    )
  }
}

export function buildRemoteTargetRpcMethods(
  deps: RemoteTargetRpcDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const { read, mutate } = createRpcBuilders()
  const homeDir = deps.sshHomeDir ?? os.homedir()
  const opsDeps: RemoteTargetOpsDeps = {
    store: deps.remoteTargetStore,
    evictRemoteTarget: (id) => deps.host.evictRemoteTarget(id),
    refreshSessionIndex: async () => deps.onSessionIndexChanged(),
  }

  return [
    [
      'remoteTargets.list',
      read(z.object({}).strict(), () => listRemoteTargetsOp(deps.remoteTargetStore)),
    ],
    [
      'remoteTargets.save',
      mutate(strictSaveSchema, async (input, context) => {
        if (input.id !== undefined && !SAFE_ID_RE.test(input.id)) {
          throw new RpcError(400, 'invalid_target_id', 'SSH target ID contains invalid characters.')
        }
        if (hasControlChars(input.host)) {
          throw new RpcError(400, 'invalid_host', 'SSH host contains invalid control characters.')
        }
        const previous = input.id ? await deps.remoteTargetStore.getTarget(input.id) : null
        if (input.id !== undefined && !previous) {
          throw new RpcError(404, 'target_not_found', 'SSH target not found.')
        }
        const nextConfig = input.configFile?.trim() || null
        const prevConfig = previous?.configFile ?? null
        if (nextConfig !== prevConfig && nextConfig !== null) {
          throw new RpcError(
            403,
            'forbidden_ssh_option',
            'Custom SSH configFile cannot be set or changed over remote RPC.'
          )
        }
        if (
          prevConfig !== null &&
          nextConfig === prevConfig &&
          previous !== null &&
          (previous.host !== input.host.trim() || previous.port !== (input.port ?? null))
        ) {
          throw new RpcError(
            403,
            'forbidden_ssh_option',
            'Clear configFile on desktop before changing host or port over remote RPC.'
          )
        }
        const nextIdentity = input.identityFile?.trim() || null
        const prevIdentity = previous?.identityFile ?? null
        if (nextIdentity !== null && nextIdentity !== prevIdentity) {
          assertAllowedIdentityFile(nextIdentity, homeDir)
        }
        let saved
        try {
          saved = await saveRemoteTargetOp(opsDeps, input, {
            failClosedForgetHostKey: true,
          })
        } catch (err) {
          if (err instanceof RpcError) throw err
          throw new RpcError(
            500,
            'ssh_save_failed',
            err instanceof Error ? err.message : String(err)
          )
        }
        deps.onAudit?.(
          `[openpi:daemon:ssh] save target=${JSON.stringify(saved.id)} host=${JSON.stringify(saved.host)} device=#${context.deviceId}`
        )
        return saved
      }),
    ],
    [
      'remoteTargets.delete',
      mutate(strictIdSchema, async ({ id }, context) => {
        const deleted = await deleteRemoteTargetOp(opsDeps, id)
        if (deleted) deps.onSessionIndexChanged()
        deps.onAudit?.(
          `[openpi:daemon:ssh] delete target=${JSON.stringify(id)} deleted=${String(deleted)} device=#${context.deviceId}`
        )
        return deleted
      }),
    ],
    [
      'remoteTargets.scanHostKey',
      mutate(strictIdSchema, async ({ id }, context) => {
        try {
          const res = await scanSshHostKeyOp(deps.remoteTargetStore, id)
          deps.onAudit?.(
            `[openpi:daemon:ssh] scanHostKey target=${JSON.stringify(id)} device=#${context.deviceId}`
          )
          return res
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (msg === 'SSH target not found') throw new RpcError(404, 'target_not_found', msg)
          throw new RpcError(400, 'ssh_scan_failed', msg)
        }
      }),
    ],
    [
      'remoteTargets.acceptHostKey',
      mutate(strictAcceptSchema, async ({ id, lines }, context) => {
        try {
          const saved = await acceptSshHostKeyOp(deps.remoteTargetStore, id, lines)
          deps.onAudit?.(
            `[openpi:daemon:ssh] acceptHostKey target=${JSON.stringify(id)} device=#${context.deviceId}`
          )
          return saved
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (msg === 'SSH target not found') throw new RpcError(404, 'target_not_found', msg)
          throw new RpcError(400, 'ssh_accept_failed', msg)
        }
      }),
    ],
    [
      'remoteTargets.forgetHostKey',
      mutate(strictIdSchema, async ({ id }, context) => {
        try {
          const saved = await forgetSshHostKeyOp(opsDeps, id)
          deps.onAudit?.(
            `[openpi:daemon:ssh] forgetHostKey target=${JSON.stringify(id)} device=#${context.deviceId}`
          )
          return saved
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (msg === 'SSH target not found') throw new RpcError(404, 'target_not_found', msg)
          throw new RpcError(400, 'ssh_forget_failed', msg)
        }
      }),
    ],
    [
      'remoteTargets.test',
      mutate(strictIdSchema, async ({ id }, context) => {
        try {
          const res = await testSshTargetOp(deps.remoteTargetStore, id)
          deps.onAudit?.(
            `[openpi:daemon:ssh] test target=${JSON.stringify(id)} ok=${String(res.ok)} device=#${context.deviceId}`
          )
          return res
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (msg === 'SSH target not found') throw new RpcError(404, 'target_not_found', msg)
          throw new RpcError(400, 'ssh_test_failed', msg)
        }
      }),
    ],
    [
      'remoteTargets.addWorkspace',
      mutate(strictAddWorkspaceSchema, async ({ targetId, remoteCwd }, context) => {
        try {
          const res = await addRemoteWorkspaceOp(opsDeps, targetId, remoteCwd)
          deps.onAudit?.(
            `[openpi:daemon:ssh] addWorkspace target=${JSON.stringify(targetId)} device=#${context.deviceId}`
          )
          return res
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (msg === 'SSH target not found') throw new RpcError(404, 'target_not_found', msg)
          throw new RpcError(400, 'ssh_workspace_failed', msg)
        }
      }),
    ],
  ]
}
