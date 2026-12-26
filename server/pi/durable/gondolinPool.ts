import type { PermissionRule, SandboxStatus } from '../../../src/lib/permissionTypes'
import type { GondolinSecretStore } from '../../services/gondolinSecretStore'
import { canonicalizeLocalPath } from '../../services/protectedPathsNorm'
import type { GondolinVmLike } from './gondolinEnv'
import {
  computeGondolinAllowedHosts,
  evaluateGondolinRequestUrl,
  GUEST_WORKSPACE,
  isGondolinShadowedVfsPath,
  isMutatingGondolinVfsOp,
  scopeSecretsToAllowedEgress,
} from './gondolinPolicy'

const DEFAULT_IDLE_TTL_MS = 15 * 60_000
const DEFAULT_SWEEP_INTERVAL_MS = 60_000

export interface GondolinStatus {
  readonly supported: boolean
  readonly vmm: 'krun' | 'qemu' | 'none'
  readonly assetsReady: boolean
  readonly platform: string
  readonly arch: string
  readonly reason?: string
}

export interface GondolinVmFactoryParams {
  readonly rootConversationId: number
  readonly workspacePath: string
  readonly isReadOnlyWorkspace: () => boolean
  readonly getEgressRules: () => readonly PermissionRule[]
  readonly secretStore?: GondolinSecretStore
}

export interface GondolinVmPoolOptions {
  readonly secretStore?: GondolinSecretStore
  readonly getEgressRules: () => readonly PermissionRule[]
  readonly createVm?: (params: GondolinVmFactoryParams) => Promise<GondolinVmLike>
  readonly idleTtlMs?: number
  readonly sweepIntervalMs?: number
  readonly now?: () => number
  readonly onWarn?: (message: string) => void
}

export interface GondolinVmPool {
  acquire(
    rootConversationId: number,
    workspacePath: string,
    isReadOnlyWorkspace: () => boolean
  ): Promise<GondolinVmLike>
  setReadOnlyResolver(rootConversationId: number, isReadOnlyWorkspace: () => boolean): void
  getActiveSandboxStatus(rootConversationId: number): SandboxStatus
  evictConversation(rootConversationId: number): Promise<void>
  evictAll(): Promise<void>
  closeAll(): Promise<void>
}

interface PooledVmEntry {
  readonly rootConversationId: number
  readonly workspacePath: string
  isReadOnly: () => boolean
  lastUsedAt: number
  vm?: GondolinVmLike
  starting?: Promise<GondolinVmLike>
  evicted: boolean
}

function detectPlatformVmm(platform: NodeJS.Platform, arch: string): 'krun' | 'qemu' | 'none' {
  if (platform === 'darwin' && arch === 'arm64') return 'krun'
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) return 'krun'
  if (platform === 'darwin' && arch === 'x64') return 'qemu'
  return 'none'
}

/**
 * Non-downloading probe of Gondolin micro-VM readiness.
 * Never calls `ensureGuestAssets()` or boots a VM.
 */
export async function probeGondolinStatus(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): Promise<GondolinStatus> {
  const vmm = detectPlatformVmm(platform, arch)
  if (vmm === 'none') {
    return {
      supported: false,
      vmm: 'none',
      assetsReady: false,
      platform,
      arch,
      reason: `Gondolin micro-VMs are supported on macOS and Linux (current: ${platform}/${arch})`,
    }
  }
  try {
    const mod = await import('@earendil-works/gondolin')
    const assetsReady = typeof mod.hasGuestAssets === 'function' ? mod.hasGuestAssets() : false
    if (assetsReady) {
      return { supported: true, vmm, assetsReady: true, platform, arch }
    }
    return {
      supported: true,
      vmm,
      assetsReady: false,
      platform,
      arch,
      reason: 'Guest image not cached yet (~200 MB alpine-base:latest downloads on first VM start)',
    }
  } catch (error) {
    return {
      supported: false,
      vmm: 'none',
      assetsReady: false,
      platform,
      arch,
      reason: `Gondolin SDK unavailable: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

async function createRealGondolinVm(params: GondolinVmFactoryParams): Promise<GondolinVmLike> {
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
            const err = Object.assign(new Error('Workspace is read-only during plan phase'), {
              code: 'EROFS',
              errno: -gondolin.ERRNO.EROFS,
            })
            throw err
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

export function createGondolinVmPool(options: GondolinVmPoolOptions): GondolinVmPool {
  const entries = new Map<number, PooledVmEntry>()
  const idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS
  const now = options.now ?? Date.now
  const vmFactory = options.createVm ?? createRealGondolinVm
  let closed = false

  const closeEntry = async (entry: PooledVmEntry): Promise<void> => {
    entry.evicted = true
    const running = entry.vm ?? (await entry.starting?.catch(() => undefined))
    entry.vm = undefined
    entry.starting = undefined
    if (running) {
      await running.close().catch((err) => {
        options.onWarn?.(
          `[gondolin] VM close error for conversation ${entry.rootConversationId}: ${String(err)}`
        )
      })
    }
  }

  const sweepTimer = setInterval(() => {
    const cutoff = now() - idleTtlMs
    for (const [rootId, entry] of [...entries.entries()]) {
      if (entry.lastUsedAt <= cutoff && !entry.starting) {
        entries.delete(rootId)
        void closeEntry(entry)
      }
    }
  }, options.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS)
  sweepTimer.unref()

  return {
    async acquire(rootConversationId, workspacePath, isReadOnlyWorkspace) {
      if (closed) throw new Error('Gondolin VM pool is closed')
      const canonicalWs = canonicalizeLocalPath(workspacePath)
      const existing = entries.get(rootConversationId)
      if (existing && !existing.evicted && existing.workspacePath === canonicalWs) {
        existing.isReadOnly = isReadOnlyWorkspace
        existing.lastUsedAt = now()
        if (existing.vm) return existing.vm
        if (existing.starting) return existing.starting
      }
      if (existing) {
        entries.delete(rootConversationId)
        await closeEntry(existing)
      }

      const entry: PooledVmEntry = {
        rootConversationId,
        workspacePath: canonicalWs,
        isReadOnly: isReadOnlyWorkspace,
        lastUsedAt: now(),
        evicted: false,
      }
      entries.set(rootConversationId, entry)
      const promise = vmFactory({
        rootConversationId,
        workspacePath: canonicalWs,
        isReadOnlyWorkspace: () => entry.isReadOnly(),
        getEgressRules: options.getEgressRules,
        secretStore: options.secretStore,
      }).then(
        async (vm) => {
          if (entry.evicted || closed || entries.get(rootConversationId) !== entry) {
            await vm.close().catch(() => undefined)
            throw new Error('Gondolin VM was evicted during startup')
          }
          entry.vm = vm
          entry.starting = undefined
          entry.lastUsedAt = now()
          return vm
        },
        (err) => {
          if (entries.get(rootConversationId) === entry) entries.delete(rootConversationId)
          entry.starting = undefined
          throw err
        }
      )
      entry.starting = promise
      return promise
    },

    setReadOnlyResolver(rootConversationId, isReadOnlyWorkspace) {
      const existing = entries.get(rootConversationId)
      if (existing) existing.isReadOnly = isReadOnlyWorkspace
    },

    getActiveSandboxStatus(rootConversationId): SandboxStatus {
      const existing = entries.get(rootConversationId)
      const fallback =
        detectPlatformVmm(process.platform, process.arch) === 'krun'
          ? 'gondolin-krun'
          : 'gondolin-qemu'
      return { active: true, backend: existing?.vm?.backend ?? fallback, scope: 'microvm' }
    },
    async evictConversation(rootConversationId) {
      const existing = entries.get(rootConversationId)
      if (!existing) return
      entries.delete(rootConversationId)
      await closeEntry(existing)
    },
    async evictAll() {
      const all = [...entries.values()]
      entries.clear()
      await Promise.allSettled(all.map(closeEntry))
    },
    async closeAll() {
      closed = true
      clearInterval(sweepTimer)
      const all = [...entries.values()]
      entries.clear()
      await Promise.allSettled(all.map(closeEntry))
    },
  }
}
