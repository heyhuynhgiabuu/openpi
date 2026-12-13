import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, ipcMain } from 'electron'
import type { OutputLine } from '../src/lib/ipc'
import { IPC, notificationSnapshotSchema } from '../src/lib/ipc'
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
  ensureFffInitialized,
  getCustomizationsHost,
  getFffHost,
  getGitHost,
  getPtyHost,
  hasFffHost,
  hasGitHost,
  hasPtyHost,
} from './services/mainHosts'
import {
  emitSessionError,
  playSoundEffect,
  setSessionIndex,
  showSystemNotification,
} from './services/notificationHost'
import { openMainWindow } from './services/mainWindowWiring'
import { dockIconPath, enrichPathFromLoginShell, getAgentDir } from './services/shellEnv'
import { startStatusWatchers } from './services/statusWatchers'
import { checkForAppUpdate, initAutoUpdater } from './services/updater'
import * as sessionHost from './session/sessionHost'
import { createDurableMainHost, type DurableMainHost } from './session/durableMainHost'
import { createPiEnvDaemonResolver } from './services/piEnvDaemonResolver'
import { registerUnifiedShutdown } from './services/mainAppShutdown'
import { openUnifiedDatabase, type UnifiedDatabase } from './services/unifiedDb'
import { createRemoteTargetStore, type RemoteTargetStore } from './session/remoteTargetStore'
import type { NotificationCapture } from './session/notificationCapture'
import { createNotificationStore, type NotificationStore } from './session/notificationStore'
import { SessionIndexStore } from './session/sessionIndex'

const currentDir = path.dirname(fileURLToPath(import.meta.url))

// Enrich macOS Finder/Dock stripped PATH from user login shell so npm/git/node resolve.
enrichPathFromLoginShell()

app.setName('OpenPi')
app.setAppUserModelId('dev.openpi.app')

const confirmHighRiskMutation = createHighRiskConfirm({
  getMainWindow: () => mainWindow,
  openBridgeGate: (input) => remoteHost?.openBridgeGate(input) ?? null,
  settleBridgeGate: (gateId, approved) => remoteHost?.settleBridgeGate(gateId, approved) ?? false,
})

// Module state is owned by sessionHost.ts; main.ts reads it via getters.
let mainWindow: BrowserWindow | null = null
let artifactWatcher: ArtifactWatcher | null = null
let appInitialized = false
let unifiedDb: UnifiedDatabase | null = null
let sessionIndex: SessionIndexStore | null = null
let notificationStore: NotificationStore | null = null
let remoteTargetStore: RemoteTargetStore | null = null
let durableMainHost: DurableMainHost | null = null

// Remote P0: off until the user enables it; never auto-starts (design doc).
let remoteHost: RemoteHost | null = null

const emitSessionEventToRemote = (event: { type?: string; id?: string }): void =>
  remoteHost?.dispatchSessionEvent(event)

// Output ring buffer replayed on GET_OUTPUT_BUFFER mount.
const OUTPUT_BUFFER_MAX = 500
const outputBuffer: OutputLine[] = []

function emitOutputLine(line: OutputLine): void {
  outputBuffer.push(line)
  if (outputBuffer.length > OUTPUT_BUFFER_MAX) outputBuffer.shift()
  mainWindow?.webContents.send(IPC.OUTPUT_APPEND, line)
}

async function emitNotificationsChanged(): Promise<void> {
  if (!notificationStore) return
  try {
    const snapshot = notificationSnapshotSchema.parse(await notificationStore.snapshot())
    mainWindow?.webContents.send(IPC.NOTIFICATIONS_UPDATE, snapshot)
  } catch (error) {
    emitOutputLine({
      level: 'warn',
      text: `[notifications] snapshot push failed: ${error instanceof Error ? error.message : String(error)}`,
      ts: Date.now(),
    })
  }
}

async function captureNotification(input: NotificationCapture): Promise<void> {
  if (!notificationStore) return
  await notificationStore.insert(input)
  await emitNotificationsChanged()
}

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
    const line: OutputLine = {
      level: 'info',
      text: `[updates] Pi ${result.latestVersion} is available; current bundled SDK is ${result.currentVersion}.`,
      ts: Date.now(),
    }
    emitOutputLine(line)
  }
}

// ─── Session host ──────────────────────────────────────────────────────────────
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
    getNotificationStore: () => notificationStore,
    emitNotificationsChanged,
    getRemoteTargetStore: () => remoteTargetStore,
    getCustomizationsHost,
    getFffHost,
    ensureFffInitialized,
    getGitHost,
    restartGitMonitoring,
    hasPtyHost,
    getPtyHost,
    confirmHighRiskMutation,
    getRemoteHost: () => remoteHost,
    emitOutputLine,
  })
}

// ─── Window ────────────────────────────────────────────────────────────────────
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

// Register localfile:// before app ready so the sandboxed renderer can load local images.
registerLocalFileScheme()
app.whenReady().then(async () => {
  if (process.platform === 'darwin') app.dock?.setIcon(dockIconPath())

  // Deferred workspaces (no session yet) still preview images.
  handleLocalFileProtocol(() => sessionHost.resolveActiveCwd() || null)

  unifiedDb = await openUnifiedDatabase(path.join(app.getPath('userData'), 'openpi.sqlite'))
  sessionIndex = await SessionIndexStore.open(unifiedDb.db)
  notificationStore = createNotificationStore(unifiedDb.db)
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
    getAgentDir,
    emitSidecarMessage: handleSidecarMessage,
    emitLoginEvent: (event) => mainWindow?.webContents.send(IPC.PROVIDER_LOGIN_EVENT, event),
    onActiveConversationChanged: () => remoteHost?.notifyActiveConversationChanged(),
    onActivityUpdate: (entry) => mainWindow?.webContents.send(IPC.SESSION_ACTIVITY_UPDATE, entry),
    captureNotification,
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
    sendSidecar: (cmd) => durableMainHost?.sendCommand(cmd) ?? false,
    onAudit: (text) => emitOutputLine({ level: 'info', text, ts: Date.now() }),
    shellDir: defaultShellDir({
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
    }),
  })

  // Wire sessionHost callbacks
  sessionHost.setOnSessionStateChanged(() => remoteHost?.notifyCapabilities())
  sessionHost.setOnRestartGitMonitoring((cwd) => void restartGitMonitoring(cwd))
  sessionHost.setOnStopGitMonitoring(() => {
    remoteGitPoll.stop()
    void getGitHost().then((host) => {
      host.stopFileTreeWatch()
      host.stopGitPoll()
    })
    void getFffHost().then((host) => host.destroyFff())
  })
  sessionHost.setOnMaybeCheckPiUpdate(() => {
    void maybeCheckPiUpdateOnStartup().catch((err) => {
      const line: OutputLine = {
        level: 'warn',
        text: `[updates] ${err instanceof Error ? err.message : String(err)}`,
        ts: Date.now(),
      }
      emitOutputLine(line)
    })
  })

  registerHandlers()
  initAutoUpdater(() => mainWindow)
  createWindow()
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

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  // Before whenReady finishes, handlers and hosts don't exist yet; it creates the first window.
  if (appInitialized && BrowserWindow.getAllWindows().length === 0) createWindow()
})

registerUnifiedShutdown(
  app,
  () => durableMainHost,
  () => unifiedDb,
  () => {
    remoteGitPoll.stop()
    if (hasGitHost())
      void getGitHost().then((g) => {
        g.stopGitPoll()
        g.stopFileTreeWatch()
      })
    if (hasFffHost()) void getFffHost().then((host) => host.destroyFff())
    sessionHost.clearSessionState()
    if (hasPtyHost()) void getPtyHost().then((p) => p.closeAll())
    void remoteHost?.disable()
  }
)
