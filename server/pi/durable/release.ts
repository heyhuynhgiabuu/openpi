import type { Context } from '@earendil-works/chord/context'
import type { Harness } from '@earendil-works/pi-durable'

export interface MultiHarnessCleanupEnv {
  cancelAllBash: () => void
  closeFileSearches: () => Promise<void>
  closeMcp: () => Promise<void>
  envController: { close: () => Promise<void> }
  clearCaches: () => void
}

/** Release multi-harness background transports and caches without failing on individual closers. */
export async function releaseMultiHarnessDeps(
  env: MultiHarnessCleanupEnv,
  closeCodemode?: () => Promise<void>
): Promise<void> {
  await Promise.allSettled([
    env.closeFileSearches(),
    env.closeMcp(),
    closeCodemode?.(),
    env.envController.close(),
  ])
  env.clearCaches()
}

/** Release everything a failed `openMultiDurableHarness` started, then rethrow the original error. */
export async function releaseMultiHarnessOnFailure(
  env: MultiHarnessCleanupEnv,
  error: unknown,
  context: Context,
  harness?: Harness,
  closeCodemode?: () => Promise<void>
): Promise<never> {
  env.cancelAllBash()
  // Stop harness tasks before closing transports; do not close `options.storage` directly (caller owns it).
  await harness?.close(context).catch(() => undefined)
  await releaseMultiHarnessDeps(env, closeCodemode)
  throw error
}
