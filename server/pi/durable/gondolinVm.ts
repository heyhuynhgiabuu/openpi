import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Harness } from '@earendil-works/pi-durable'
import type { PermissionRule } from '../../../src/lib/permissionTypes'
import type { GondolinSecretStore } from '../../services/gondolinSecretStore'
import { canonicalizeLocalPath } from '../../services/protectedPathsNorm'
import type { GondolinVmLike } from './gondolinEnv'
import {
  computeGondolinAllowedHosts,
  evaluateGondolinRequestUrl,
  GUEST_WORKSPACE,
  isGondolinShadowedVfsPath,
  isMutatingGondolinVfsOp,
  isUnsafeGondolinSymlinkTarget,
  scopeSecretsToAllowedEgress,
} from './gondolinPolicy'
import { conversationIdOf } from './ids'
import { isSplitOrchestrator, OrchestratorDoc } from './orchestratorDoc'

export interface GondolinVmFactoryParams {
  readonly rootConversationId: number
  readonly workspacePath: string
  readonly isReadOnlyWorkspace: () => boolean
  readonly getEgressRules: () => readonly PermissionRule[]
  readonly secretStore?: GondolinSecretStore
}

export function detectPlatformVmm(
  platform: NodeJS.Platform,
  arch: string
): 'krun' | 'qemu' | 'none' {
  if (platform === 'darwin' && arch === 'arm64') return 'krun'
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) return 'krun'
  if (platform === 'darwin' && arch === 'x64') return 'qemu'
  return 'none'
}

export async function createRealGondolinVm(
  params: GondolinVmFactoryParams
): Promise<GondolinVmLike> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new Error(`Gondolin micro-VMs are not supported on ${process.platform}`)
  }
  const canonicalWorkspace = canonicalizeLocalPath(params.workspacePath)
  const secrets = params.secretStore ? await params.secretStore.resolveSecretsForVm() : {}
  const rules = params.getEgressRules()
  const allowedHosts = computeGondolinAllowedHosts(rules)
  const scopedSecrets = scopeSecretsToAllowedEgress(secrets, rules)

  const gondolin = await import('@earendil-works/gondolin')
  const { httpHooks, env: secretPlaceholderEnv } = gondolin.createHttpHooks({
    allowedHosts,
    blockInternalRanges: true,
    secrets: scopedSecrets,
    secretPlaceholderMode: 'unique',
    replaceSecretsInQuery: false,
    isRequestAllowed: (req) => evaluateGondolinRequestUrl(req.url, params.getEgressRules()),
  })

  const workspaceMount = new gondolin.ShadowProvider(
    new gondolin.RealFSProvider(canonicalWorkspace),
    {
      shouldShadow: (ctx) => isGondolinShadowedVfsPath(ctx.path),
      writeMode: 'deny',
      denySymlinkBypass: true,
    }
  )

  const vm = await gondolin.VM.create({
    vfs: {
      mounts: { [GUEST_WORKSPACE]: workspaceMount },
      hooks: {
        before: (ctx) => {
          if (params.isReadOnlyWorkspace() && isMutatingGondolinVfsOp(ctx.op, ctx.flags)) {
            throw Object.assign(new Error('Workspace is read-only during plan phase'), {
              code: 'EROFS',
              errno: -gondolin.ERRNO.EROFS,
            })
          }
          if (ctx.op === 'symlink') {
            const target = 'target' in ctx && typeof ctx.target === 'string' ? ctx.target : ''
            if (isUnsafeGondolinSymlinkTarget(ctx.path ?? '', target)) {
              throw Object.assign(
                new Error('Symlink target escapes workspace or hits shadowed path'),
                {
                  code: 'EPERM',
                  errno: -gondolin.ERRNO.EPERM,
                }
              )
            }
          }
        },
      },
    },
    httpHooks,
    env: {
      ...secretPlaceholderEnv,
      TERM: 'xterm-256color',
      HOME: '/root',
    },
    dns: { mode: 'synthetic' },
    sessionLabel: `coca-conv-${params.rootConversationId}`,
  })

  const backend: 'gondolin-krun' | 'gondolin-qemu' =
    detectPlatformVmm(process.platform, process.arch) === 'krun' ? 'gondolin-krun' : 'gondolin-qemu'

  return {
    backend,
    exec: (command, execOpts) => vm.exec(command, execOpts),
    close: () => vm.close(),
  }
}

/**
 * Subscribe to `OrchestratorDoc` commits for a Gondolin root conversation so background
 * processes inside the VM immediately see `EROFS` whenever `phase` flips to `'plan'`.
 */
export function attachGondolinOrchestratorWatch(
  harness: Harness,
  rootConversationId: number,
  onReadOnlyChange: (readOnly: boolean) => void
): () => Promise<void> {
  let stopped = false
  let closeWatch: (() => Promise<void>) | undefined
  void harness
    .watchDoc(OrchestratorDoc, conversationIdOf(rootConversationId), BACKGROUND_CONTEXT)
    .then(async (watch) => {
      if (!watch) return
      if (stopped) {
        await watch.stop().catch(() => undefined)
        return
      }
      closeWatch = async () => {
        await watch.stop().catch(() => undefined)
      }
      onReadOnlyChange(isSplitOrchestrator(watch.value) && watch.value.phase === 'plan')
      watch.start(async (call) => {
        if (stopped || call.kind !== 'value') return
        onReadOnlyChange(isSplitOrchestrator(call.value) && call.value.phase === 'plan')
      })
    })
    .catch(() => undefined)
  return async () => {
    stopped = true
    await closeWatch?.()
  }
}
