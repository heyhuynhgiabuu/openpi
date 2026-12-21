import { BrowserWindow, safeStorage, type App } from 'electron'
import { createElectronSafeStorageCipher } from './credentials/credentialStore'
import { runLegacyCredentialMigration } from './credentials/runLegacyMigration'
import type { ElectronStartupMode } from './daemonAttachConfig'
import { startElectronAttachMode } from './daemonAttachWindow'

export type NonEmbeddedStartupMode = Exclude<ElectronStartupMode, { readonly mode: 'embedded' }>

/**
 * Runs Electron in either one-shot credential migration mode (`--migrate-credentials-to-key-file`)
 * or hardened thin-shell attach mode (`--attach`, `OPENPI_DAEMON_URL`, `OPENPI_DAEMON_SOCKET`).
 * Neither mode acquires `daemon.lock` for embedded runtime, opens `openpi.sqlite` as a writer
 * alongside a daemon, or terminates an external daemon on quit.
 */
export async function runNonEmbeddedMode(options: {
  readonly app: App
  readonly currentDir: string
  readonly startupMode: NonEmbeddedStartupMode
}): Promise<void> {
  const { app, currentDir, startupMode } = options
  try {
    await app.whenReady()
    if (startupMode.mode === 'migrate') {
      const summary = await runLegacyCredentialMigration({
        userDataDir: app.getPath('userData'),
        keyFilePath: startupMode.keyFilePath,
        appVersion: app.getVersion(),
        legacyCipher: createElectronSafeStorageCipher(safeStorage),
      })
      console.log(JSON.stringify({ event: 'credentials_migrated', ...summary }))
      app.exit(0)
      return
    }

    const started = await startElectronAttachMode({
      app,
      currentDir,
      target: startupMode.target,
    })
    let shuttingDown = false
    app.on('window-all-closed', () => (process.platform !== 'darwin' ? app.quit() : undefined))
    app.on('activate', () =>
      BrowserWindow.getAllWindows().length === 0 ? started.createWindow() : undefined
    )
    app.on('before-quit', (event) => {
      if (shuttingDown) return
      event.preventDefault()
      shuttingDown = true
      void started.stop().finally(() => app.exit(0))
    })
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    app.exit(1)
  }
}
