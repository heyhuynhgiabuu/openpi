export interface LoadedDaemonEntry {
  runDaemonEntry(argv?: readonly string[]): Promise<void>
  runDaemonOfflineCommand(argv: readonly string[]): Promise<boolean>
}

export type DaemonEntryLoader = () => Promise<LoadedDaemonEntry>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Dynamically loads the standalone daemon bundle (`out/daemon/index.js`) so the thin
 * `openpi` CLI entrypoint keeps startup fast and avoids pulling Pi/SQLite/PTY into
 * lightweight commands. Runs in-process so `launchd`/`systemd` signals hit one PID.
 */
export const loadBundledDaemonEntry: DaemonEntryLoader = async () => {
  const targetUrl = new URL('../daemon/index.js', import.meta.url).href
  const mod: unknown = await import(targetUrl)
  if (!isRecord(mod)) {
    throw new Error(`Invalid daemon bundle module at ${targetUrl}`)
  }
  const runDaemonEntry = mod.runDaemonEntry
  const runDaemonOfflineCommand = mod.runDaemonOfflineCommand
  if (typeof runDaemonEntry !== 'function' || typeof runDaemonOfflineCommand !== 'function') {
    throw new Error(
      `Daemon bundle at ${targetUrl} is outdated or incomplete. Rebuild with \`npm run build\`.`
    )
  }
  return {
    runDaemonEntry: (argv?: readonly string[]) =>
      Promise.resolve(runDaemonEntry(argv) as Promise<void>),
    runDaemonOfflineCommand: (argv: readonly string[]) =>
      Promise.resolve(runDaemonOfflineCommand(argv) as Promise<boolean>),
  }
}
