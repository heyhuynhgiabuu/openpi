import {
  acquireDaemonLock,
  DaemonLockConflictError,
  type DaemonLockHandle,
} from '../../daemon/lock'

export type { DaemonLockHandle }

/**
 * Acquires the shared single-writer `daemon.lock` for the desktop `userData`
 * directory so desktop and headless `openpi-daemon` cannot open `openpi.sqlite`
 * simultaneously.
 */
export function acquireDesktopLock(userDataDir: string, version: string): DaemonLockHandle {
  try {
    return acquireDaemonLock(userDataDir, { version })
  } catch (error) {
    if (error instanceof DaemonLockConflictError) {
      throw new Error(
        `Another OpenPi instance or daemon (PID ${error.existing.pid}) is already using ${userDataDir}. Stop it before launching OpenPi desktop.`,
        { cause: error }
      )
    }
    throw error
  }
}

/** Idempotently releases the desktop lock during shutdown or startup failure. */
export function releaseDesktopLock(lock: DaemonLockHandle | null): void {
  if (!lock) return
  try {
    lock.release()
  } catch {
    // Shutdown must never hang or crash on lock cleanup.
  }
}
