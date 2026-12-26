import type { PermissionRule, SandboxStatus } from '../../../src/lib/permissionTypes'
import type { GondolinSecretStore } from '../../services/gondolinSecretStore'
import { canonicalizeLocalPath } from '../../services/protectedPathsNorm'
import type { GondolinVmLike } from './gondolinEnv'
import { createRealGondolinVm, detectPlatformVmm, type GondolinVmFactoryParams } from './gondolinVm'

export type { GondolinVmFactoryParams }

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
  activeExecs: number
  vm?: GondolinVmLike
  starting?: Promise<GondolinVmLike>
  evicted: boolean
}

function wrapPooledVm(
  entry: PooledVmEntry,
  rawVm: GondolinVmLike,
  now: () => number
): GondolinVmLike {
  return {
    backend: rawVm.backend,
    close: () => rawVm.close(),
    exec(command, opts) {
      entry.activeExecs += 1
      entry.lastUsedAt = now()
      let released = false
      const release = () => {
        if (released) return
        released = true
        entry.activeExecs = Math.max(0, entry.activeExecs - 1)
        entry.lastUsedAt = now()
      }
      let proc: ReturnType<GondolinVmLike['exec']>
      try {
        proc = rawVm.exec(command, opts)
      } catch (err) {
        release()
        throw err
      }
      const tracked = Promise.resolve(proc).finally(release)
      return Object.assign(tracked, {
        output: () => proc.output(),
      })
    },
  }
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
      if (entry.activeExecs === 0 && entry.lastUsedAt <= cutoff && !entry.starting) {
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
        activeExecs: 0,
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
        async (rawVm) => {
          if (entry.evicted || closed || entries.get(rootConversationId) !== entry) {
            await rawVm.close().catch(() => undefined)
            throw new Error('Gondolin VM was evicted during startup')
          }
          const wrapped = wrapPooledVm(entry, rawVm, now)
          entry.vm = wrapped
          entry.starting = undefined
          entry.lastUsedAt = now()
          return wrapped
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
