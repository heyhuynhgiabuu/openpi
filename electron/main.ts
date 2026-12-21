import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron'
import { registerLazyOAuthFlows } from '@earendil-works/pi-ai/lazy-oauth'
import { IPC, type OutputLine } from '../src/lib/ipc'
import { registerMainIpcHandlers } from './ipc/register'
import { createSidecarMessageHandler } from './pi/messages'
import { createRemoteHost, defaultShellDir, type RemoteHost } from './remote/remoteHost'
import { checkPiUpdate } from './pi/updater'
import { getRemoteGitStatus } from './git/remoteGit'
import { createRemoteGitPoll } from './git/remoteGitPoll'
import { createRestartGitMonitoring } from './services/gitMonitor'
import { artifactWorkspacePath } from './services/artifactCwd'
import { type ArtifactWatcher, startArtifactWatcher } from './services/artifactWatcher'
import { createHighRiskConfirm } from './services/highRiskConfirm'
import { installProcessCrashHooks } from './services/processCrashHooks'
import { handleLocalFileProtocol, registerLocalFileScheme } from './services/localFileProtocol'
import {
  destroyLocalSearchHosts,
  getCustomizationsHost,
  getGitHost,
  getPtyHost,
  hasGitHost,
  hasPtyHost,
} from './services/mainHosts'
import { createElectronSafeStorageCipher } from './services/credentials/credentialStore'
import {
  emitSessionError,
  playSoundEffect,
  setSessionIndex,
  showSystemNotification,
} from './services/notificationHost'
import { openMainWindow } from './services/mainWindowWiring'
import { installNetworkProxy } from './services/networkProxy'
import { dockIconPath, enrichEnvFromLoginShell, getAgentDir } from './services/shellEnv'
import { startStatusWatchers } from './services/statusWatchers'
import { checkForAppUpdate, initAutoUpdater } from './services/updater'
import * as sessionHost from './session/sessionHost'
import { createDurableMainHost, type DurableMainHost } from './session/durableMainHost'
import { createPiEnvDaemonResolver } from './services/piEnvDaemonResolver'
import { openPermissionStore, type PermissionStore } from './services/permissionStore'
import { registerHardProtectedRoots } from './services/protectedPaths'
import { warmLocalSandbox } from './services/localSandbox'
import {
  acquireDesktopLock,
  releaseDesktopLock,
  type DaemonLockHandle,
} from './services/desktopLock'
import { registerUnifiedShutdown } from './services/mainAppShutdown'
import { handleStartupFailure, notifyCorruptRecovery } from './services/sqliteErrors'
import { openUnifiedDatabase, type UnifiedDatabase } from './services/unifiedDb'
import { createRemoteTargetStore, type RemoteTargetStore } from './session/remoteTargetStore'
import { createNotificationMainWiring } from './session/notificationMain'
import { SessionIndexStore } from './session/sessionIndex'

const currentDir = path.dirname(fileURLToPath(import.meta.url))
enrichEnvFromLoginShell()
registerLazyOAuthFlows()
app.setName('OpenPi')
app.setAppUserModelId('dev.openpi.app')

const confirmHighRiskMutation = createHighRiskConfirm({
  getMainWindow: () => mainWindow,
  openBridgeGate: (input) => remoteHost?.openBridgeGate(input) ?? null,
  settleBridgeGate: (gateId, approved) => remoteHost?.settleBridgeGate(gateId, approved) ?? false,
})

let mainWindow: BrowserWindow | null = null
let artifactWatcher: ArtifactWatcher | null = null
let appInitialized = false
let desktopLock: DaemonLockHandle | null = null
let unifiedDb: UnifiedDatabase | null = null
let sessionIndex: SessionIndexStore | null = null
let permissionStore: PermissionStore | null = null
let remoteTargetStore: RemoteTargetStore | null = null
let durableMainHost: DurableMainHost | null = null
let remoteHost: RemoteHost | null = null

const releaseHeldLock = (): void => {
  releaseDesktopLock(desktopLock)
  desktopLock = null
}
const emitSessionEventToRemote = (event: { type?: string; id?: string }): void =>
  remoteHost?.dispatchSessionEvent(event)
const OUTPUT_BUFFER_MAX = 500
const outputBuffer: OutputLine[] = []
function emitOutputLine(line: OutputLine): void {
  outputBuffer.push(line)
  if (outputBuffer.length > OUTPUT_BUFFER_MAX) outputBuffer.shift()
  mainWindow?.webContents.send(IPC.OUTPUT_APPEND, line)
}

const notifications = createNotificationMainWiring({
  sendSnapshot: (snapshot) => mainWindow?.webContents.send(IPC.NOTIFICATIONS_UPDATE, snapshot),
  emitOutputLine,
})
installProcessCrashHooks(emitOutputLine)
const remoteGitPoll = createRemoteGitPoll({
  getStatus: (key) => getRemoteGitStatus(durableMainHost, key),
  onChange: (status) => mainWindow?.webContents.send(IPC.GIT_STATUS_CHANGED, status),
})
const restartGitMonitoring = createRestartGitMonitoring({
  getMainWindow: () => mainWindow,
  remoteGitPoll,
})

async function maybeCheckPiUpdateOnStartup(): Promise<void> {
  if (sessionIndex?.getPref('updates.check_on_startup') === 'false') return
  const result = await checkPiUpdate()
  if (result.updateAvailable) {
    emitOutputLine({
      level: 'info',
      text: `[updates] Pi ${result.latestVersion} is available; current bundled SDK is ${result.currentVersion}.`,
      ts: Date.now(),
    })
  }
}

const handleSidecarMessage = createSidecarMessageHandler({
  getMainWindow: () => mainWindow,
  normalizeSessionReady: sessionHost.normalizeSessionReady,
  applySessionReady: sessionHost.applySessionReady,
  refreshSessionIndex: sessionHost.refreshSessionIndex,
  resolveActiveCwd: sessionHost.resolveActiveCwd,
  resolveActiveSessionKey: () => sessionHost.getSessionState()?.sessionFile ?? null,
  showSystemNotification,
  playSoundEffect,
  getGitHost,
  emitSessionError,
  emitOutputLine,
  emitSessionEvent: emitSessionEventToRemote,
  bridgeExtensionUi: (request, relay) => remoteHost?.bridgeExtensionUi(request, relay) ?? false,
  sendExtensionUiResponse: (response) => {
    durableMainHost?.resolveExtensionUi(response)
  },
})

function registerHandlers(): void {
  registerMainIpcHandlers({
    ipcMain,
    getMainWindow: () => mainWindow,
    outputBuffer,
    getSessionIndex: () => sessionIndex,
    getPermissionStore: () => permissionStore,
    getNotificationStore: notifications.getStore,
    emitNotificationsChanged: notifications.emitNotificationsChanged,
    getRemoteTargetStore: () => remoteTargetStore,
    getCustomizationsHost,
    getGitHost,
    restartGitMonitoring,
    hasPtyHost,
    getPtyHost,
    confirmHighRiskMutation,
    getRemoteHost: () => remoteHost,
    emitOutputLine,
  })
}

function createWindow(): void {
  openMainWindow({
    currentDir,
    getMainWindow: () => mainWindow,
    setMainWindow: (win) => {
      mainWindow = win
    },
    getDurableMainHost: () => durableMainHost,
    getSessionIndex: () => sessionIndex,
    resendArtifacts: () => artifactWatcher?.resend(),
  })
}

registerLocalFileScheme()
app
  .whenReady()
  .then(async () => {
    if (process.platform === 'darwin') app.dock?.setIcon(dockIconPath())
    handleLocalFileProtocol(() => sessionHost.resolveActiveCwd() || null)
    await installNetworkProxy({
      log: (level, text) => emitOutputLine({ level, text, ts: Date.now() }),
    })

    const warnLog = (text: string) => emitOutputLine({ level: 'warn', text, ts: Date.now() })
    registerHardProtectedRoots([app.getPath('userData')])
    warmLocalSandbox(warnLog)
    desktopLock = acquireDesktopLock(app.getPath('userData'), app.getVersion())
    unifiedDb = await openUnifiedDatabase(path.join(app.getPath('userData'), 'openpi.sqlite'), {
      recoverOnCorrupt: true,
      onWarn: warnLog,
    })
    sessionIndex = await SessionIndexStore.open(unifiedDb.db)
    permissionStore = await openPermissionStore(unifiedDb.db, sessionIndex)
    notifications.open(unifiedDb.db)
    remoteTargetStore = createRemoteTargetStore(
      unifiedDb.db,
      path.join(app.getPath('userData'), 'ssh_known_hosts')
    )
    const resolveRemoteBinary = createPiEnvDaemonResolver({
      resourcesPath: process.resourcesPath,
      cacheDir: path.join(app.getPath('userData'), 'pi-env-cache'),
      appVersion: app.getVersion(),
    })
    setSessionIndex(sessionIndex)
    sessionHost.setSessionHostSessionIndex(sessionIndex)

    durableMainHost = createDurableMainHost({
      unifiedDb,
      sessionIndex,
      permissionStore,
      getAgentDir,
      credentialCipher: createElectronSafeStorageCipher(safeStorage),
      emitSidecarMessage: handleSidecarMessage,
      emitLoginEvent: (event) => mainWindow?.webContents.send(IPC.PROVIDER_LOGIN_EVENT, event),
      openExternal: (url) => shell.openExternal(url),
      showSystemNotification,
      onActiveConversationChanged: () => remoteHost?.notifyActiveConversationChanged(),
      onActivityUpdate: (entry) => mainWindow?.webContents.send(IPC.SESSION_ACTIVITY_UPDATE, entry),
      captureNotification: notifications.captureNotification,
      onSessionIndexChanged: () => mainWindow?.webContents.send(IPC.SESSION_INDEX_UPDATED),
      resolveSshTarget: (targetId) =>
        Promise.resolve(remoteTargetStore?.resolveSshTarget(targetId) ?? null),
      resolveRemoteBinary,
      log: (level, text) => emitOutputLine({ level, text, ts: Date.now() }),
    })
    sessionHost.setSessionHostDurableHost(durableMainHost)

    remoteHost = createRemoteHost({
      sessionIndex: () => sessionIndex,
      getAgentDir,
      getSessionState: sessionHost.getSessionState,
      activeWorkspacePath: sessionHost.activeWorkspacePath,
      subscribeView: (listener) =>
        durableMainHost
          ? durableMainHost.subscribeActiveConversationView(listener)
          : Promise.resolve(null),
      getDurableTrajectory: (conversationId) => {
        if (!durableMainHost) throw new Error('Durable host is not ready')
        return durableMainHost.getSessionTrajectory(conversationId)
      },
      onRemoteEnabled: async () => {
        await durableMainHost?.replayPendingUiGates()
      },
      dispatchCommand: (cmd) => durableMainHost?.sendCommand(cmd) ?? false,
      onAudit: (text) => emitOutputLine({ level: 'info', text, ts: Date.now() }),
      shellDir: defaultShellDir({
        packaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
      }),
    })
    sessionHost.setOnSessionStateChanged(() => remoteHost?.notifyCapabilities())
    sessionHost.setOnRestartGitMonitoring((cwd) => void restartGitMonitoring(cwd))
    sessionHost.setOnStopGitMonitoring(() => {
      remoteGitPoll.stop()
      void getGitHost().then((h) => (h.stopFileTreeWatch(), h.stopGitPoll()))
      destroyLocalSearchHosts()
    })
    sessionHost.setOnMaybeCheckPiUpdate(() => {
      void maybeCheckPiUpdateOnStartup().catch((err) =>
        warnLog(`[updates] ${err instanceof Error ? err.message : String(err)}`)
      )
    })
    registerHandlers()
    initAutoUpdater(() => mainWindow)
    createWindow()
    notifyCorruptRecovery(unifiedDb.recoveredFromCorruptPath, (o) => dialog.showMessageBox(o))
    appInitialized = true
    startStatusWatchers({
      getMainWindow: () => mainWindow,
      getSessionIndex: () => sessionIndex,
      checkForAppUpdate,
    })
    artifactWatcher = startArtifactWatcher({
      getMainWindow: () => mainWindow,
      getWorkspacePath: artifactWorkspacePath,
    })
    app.on('before-quit', () => artifactWatcher?.stop())
  })
  .catch(
    (err) => (releaseHeldLock(), handleStartupFailure(err, dialog.showErrorBox, (c) => app.exit(c)))
  )
app.on('window-all-closed', () => (process.platform !== 'darwin' ? app.quit() : undefined))
app.on('activate', () =>
  appInitialized && BrowserWindow.getAllWindows().length === 0 ? createWindow() : undefined
)
registerUnifiedShutdown(
  app,
  () => durableMainHost,
  () => unifiedDb,
  () => {
    remoteGitPoll.stop()
    if (hasGitHost()) void getGitHost().then((g) => (g.stopGitPoll(), g.stopFileTreeWatch()))
    destroyLocalSearchHosts(true)
    sessionHost.clearSessionState()
    if (hasPtyHost()) void getPtyHost().then((p) => p.closeAll())
    void remoteHost?.disable()
  },
  releaseHeldLock
)
