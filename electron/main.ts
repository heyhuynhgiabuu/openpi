import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, ipcMain } from 'electron'
import type { GitStatusResult, OutputLine } from '../src/lib/ipc'
import { IPC } from '../src/lib/ipc'
import { registerMainIpcHandlers } from './ipc/register'
import { createSidecarMessageHandler } from './pi/messages'
import { createRemoteHost, defaultShellDir, type RemoteHost } from './remote/remoteHost'
import type { SidecarCommand, SidecarMessage } from './pi/sidecar'
import { checkPiUpdate } from './pi/updater'
import { startArtifactWatcher } from './services/artifactWatcher'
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
  setMainWindow,
  setSessionIndex,
  showSystemNotification,
} from './services/notificationHost'
import { dockIconPath, enrichPathFromLoginShell, getAgentDir } from './services/shellEnv'
import { startStatusWatchers } from './services/statusWatchers'
import { checkForAppUpdate, initAutoUpdater } from './services/updater'
import { createMainWindow } from './services/windowHost'
import { bindWebContents } from './services/workbenchContext'
import * as sessionHost from './session/sessionHost'
import { createDurableMainHost, type DurableMainHost } from './session/durableMainHost'
import { registerUnifiedShutdown } from './services/mainAppShutdown'
import { openUnifiedDatabase, type UnifiedDatabase } from './services/unifiedDb'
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
let unifiedDb: UnifiedDatabase | null = null
let sessionIndex: SessionIndexStore | null = null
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

installProcessCrashHooks(emitOutputLine)

async function restartGitMonitoring(cwd: string): Promise<void> {
  const git = await getGitHost()
  git.startGitPoll(cwd, (status: GitStatusResult) => {
    mainWindow?.webContents.send(IPC.GIT_STATUS_CHANGED, status)
  })
  git.startFileTreeWatch(cwd, () => {
    mainWindow?.webContents.send(IPC.FILE_TREE_CHANGED)
  })
}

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
  showSystemNotification,
  playSoundEffect,
  getGitHost,
  emitSessionError,
  emitOutputLine,
  emitSessionEvent: emitSessionEventToRemote,
  bridgeExtensionUi: (request, relay) => remoteHost?.bridgeExtensionUi(request, relay) ?? false,
  sendExtensionUiResponse: (response) => {
    if (durableMainHost?.resolveExtensionUi(response)) return
    sessionHost.getPiSidecarHost()?.send({
      type: 'extension_ui_response',
      id: response.id,
      cancelled: response.cancelled,
      confirmed: response.confirmed,
      value: response.value,
      approved: response.approved,
      remember: response.remember,
    })
  },
})

function registerHandlers(): void {
  registerMainIpcHandlers({
    ipcMain,
    getMainWindow: () => mainWindow,
    outputBuffer,
    getSessionIndex: () => sessionIndex,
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
    createRequestId: sessionHost.createRequestId,
    requestSidecar: <T extends SidecarMessage>(message: SidecarCommand & { requestId: string }) =>
      sessionHost.getPiSidecarHost()?.request<T>(message) ??
      Promise.reject(new Error('Pi sidecar not running')),
    sendSidecar: (message: SidecarCommand) => sessionHost.getPiSidecarHost()?.send(message),
  })
}

// ─── Window ────────────────────────────────────────────────────────────────────
function createWindow(): void {
  let windowWebContentsId: number | null = null
  mainWindow = createMainWindow({
    currentDir,
    getPtyHost,
    getSessionIndex: () => sessionIndex,
    onWindowReady: () => {
      if (sessionHost.isSdkRuntimeSelected()) {
        sessionHost.ensurePiSidecarStarted()
      } else {
        void durableMainHost?.warmup().then(() => sessionHost.refreshSessionIndex())
      }
    },
    showDeferredWorkspace: sessionHost.showDeferredWorkspace,
    refreshSessionIndex: sessionHost.refreshSessionIndex,
    onClosed: () => {
      mainWindow = null
      if (windowWebContentsId !== null) void durableMainHost?.cleanupSender(windowWebContentsId)
    },
  })
  windowWebContentsId = mainWindow.webContents.id
}

// Register localfile:// before app ready so the sandboxed renderer can load local images.
registerLocalFileScheme()
app.whenReady().then(async () => {
  if (process.platform === 'darwin') app.dock?.setIcon(dockIconPath())

  handleLocalFileProtocol(() => sessionHost.getSessionState()?.cwd ?? null)

  unifiedDb = await openUnifiedDatabase(path.join(app.getPath('userData'), 'openpi.sqlite'))
  sessionIndex = await SessionIndexStore.open(unifiedDb.db)
  setSessionIndex(sessionIndex)
  sessionHost.setSessionHostSessionIndex(sessionIndex)

  durableMainHost = createDurableMainHost({
    unifiedDb,
    sessionIndex,
    getAgentDir,
    emitSidecarMessage: handleSidecarMessage,
    emitLoginEvent: (event) => mainWindow?.webContents.send(IPC.PROVIDER_LOGIN_EVENT, event),
    onActiveConversationChanged: () => remoteHost?.notifyActiveConversationChanged(),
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
    sendSidecar: (cmd) => {
      const rt = sessionHost.getSessionState()?.runtime
      if (durableMainHost && (rt ? rt === 'durable' : !sessionHost.isSdkRuntimeSelected())) {
        return durableMainHost.sendCommand(cmd)
      }
      return sessionHost.getPiSidecarHost()?.send(cmd) ?? false
    },
    onAudit: (text) => emitOutputLine({ level: 'info', text, ts: Date.now() }),
    shellDir: defaultShellDir({
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
    }),
  })

  // Wire sessionHost callbacks
  sessionHost.setOnSidecarMessage(handleSidecarMessage)
  sessionHost.setOnSessionStateChanged(() => remoteHost?.notifyCapabilities())
  sessionHost.setOnOutputLine(emitOutputLine)
  sessionHost.setOnRestartGitMonitoring((cwd) => void restartGitMonitoring(cwd))
  sessionHost.setOnStopGitMonitoring(() => {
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
  createWindow()
  setMainWindow(mainWindow)
  sessionHost.setSessionHostMainWindow(mainWindow)

  initAutoUpdater(mainWindow)
  if (mainWindow) bindWebContents(mainWindow.webContents)

  startStatusWatchers({
    getMainWindow: () => mainWindow,
    getSessionIndex: () => sessionIndex,
    getPiSidecarHost: sessionHost.getPiSidecarHost,
    checkForAppUpdate,
  })

  const artifactWatcher = startArtifactWatcher({
    getMainWindow: () => mainWindow,
    getWorkspacePath: () => sessionHost.activeWorkspacePath(),
  })

  app.on('before-quit', () => artifactWatcher.stop())
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})

registerUnifiedShutdown(
  app,
  () => durableMainHost,
  () => unifiedDb,
  () => {
    if (hasGitHost())
      void getGitHost().then((g) => {
        g.stopGitPoll()
        g.stopFileTreeWatch()
      })
    if (hasFffHost()) void getFffHost().then((host) => host.destroyFff())
    if (sessionHost.getPiSidecarHost()) void sessionHost.getPiSidecarHost()?.stop()
    sessionHost.clearSessionState()
    if (hasPtyHost()) void getPtyHost().then((p) => p.closeAll())
    void remoteHost?.disable()
  }
)
