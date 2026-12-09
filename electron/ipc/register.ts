import type { BrowserWindow, IpcMain } from 'electron'
import type { OutputLine } from '../../src/lib/ipc'
import type * as GitHost from '../git/gitHost'
import { registerGitIpc } from '../git/ipc'
import { registerExtensionUiHandlers } from '../pi/extensionUiHost'
import { registerProviderHandlers } from '../pi/providerHost'
import type { SidecarCommand, SidecarMessage } from '../pi/sidecar'
import { checkPiUpdate, installPiUpdate } from '../pi/updater'
import type * as CustomizationsHost from '../services/customizations'
import type * as FffHost from '../services/fffHost'
import { emitSessionError, playSoundEffectId } from '../services/notificationHost'
import { filterBlockedPaths } from '../services/protectedPaths'
import type { PtyHost } from '../services/ptyHost'
import { getSettings, saveSettings as writeSettings } from '../services/settingsHost'
import { getAgentDir, getAppInfo } from '../services/shellEnv'
import {
  checkForAppUpdate,
  openReleasePage,
  quitAndInstall,
  readChangelog,
} from '../services/updater'
import {
  buildWorkbenchContextPrefix,
  getWorkbenchContext,
  updateTerminalOutput,
  updateVisibleFile,
} from '../services/workbenchContext'
import { registerRemoteIpc } from '../remote/settingsIpc'
import type { RemoteHost } from '../remote/remoteHost'
import { registerSessionArchiveIpc } from '../session/archiveIpc'
import { parseDurableSessionPath } from '../session/durablePath'
import { registerSessionsIpc } from '../session/ipc'
import * as sessionHost from '../session/sessionHost'
import type { SessionIndexStore } from '../session/sessionIndex'
import { threadCwdRegistry } from '../session/threadCwd'
import { registerAgentReviewIpc } from './agentReview'
import { registerConversationViewIpc } from './conversationView'
import { registerCustomizationsIpc } from './customizations'
import { RUNTIME_PREF_KEY } from '../pi/runtimePreference'
import { registerDiagnosticsIpc } from './diagnostics'
import { registerFileIpc } from './files'
import { registerPreferencesIpc } from './preferences'
import { registerPtyIpc } from './pty'
import { registerResourcesIpc } from './resources'
import { createAuthorizedIpcMain } from './safeIpc'
import { registerSearchIpc } from './search'
import { registerSettingsIpc } from './settings'
import { registerSoundIpc } from './sound'
import { registerThemeIpc } from './themes'
import { registerUpdateIpc } from './update'
import { registerWorkbenchIpc } from './workbench'
import { registerWorkspacesIpc } from './workspaces'

type PtyHostInstance = InstanceType<typeof PtyHost>

interface RegisterMainIpcHandlersDeps {
  ipcMain: IpcMain
  getMainWindow: () => BrowserWindow | null
  outputBuffer: OutputLine[]
  getSessionIndex: () => SessionIndexStore | null
  getRemoteHost: () => RemoteHost | null
  getCustomizationsHost: () => Promise<typeof CustomizationsHost>
  getFffHost: () => Promise<typeof FffHost>
  ensureFffInitialized: (cwd: string) => Promise<typeof FffHost | null>
  getGitHost: () => Promise<typeof GitHost>
  restartGitMonitoring: (cwd: string) => Promise<void>
  hasPtyHost: () => boolean
  getPtyHost: () => Promise<PtyHostInstance>
  confirmHighRiskMutation: (options: {
    title: string
    message: string
    detail: string
  }) => Promise<boolean>
  emitOutputLine: (line: OutputLine) => void
  createRequestId: () => string
  requestSidecar: <T extends SidecarMessage>(
    message: SidecarCommand & { requestId: string }
  ) => Promise<T>
  sendSidecar: (message: SidecarCommand) => void
}

async function getCommitAgentContext(
  sessionIndex: SessionIndexStore | null
): Promise<string | undefined> {
  const sessionFile = sessionHost.getSessionState()?.sessionFile
  if (!sessionFile) return undefined
  try {
    const durableId = parseDurableSessionPath(sessionFile)
    const page =
      durableId !== null
        ? await sessionHost.getDurableMainHost()?.getSessionHistoryPage(durableId, { limit: 10 })
        : sessionIndex
          ? await sessionIndex.getSessionMessages(sessionFile, { limit: 10 })
          : undefined
    if (!page) return undefined
    for (let index = page.messages.length - 1; index >= 0; index--) {
      const message = page.messages[index]
      if (message?.role === 'assistant' && message.text) return message.text
    }
  } catch {
    // non-fatal — session messages may not be available
  }
  return undefined
}

export function registerMainIpcHandlers(rawDeps: RegisterMainIpcHandlersDeps): void {
  const deps = {
    ...rawDeps,
    ipcMain: createAuthorizedIpcMain(rawDeps.ipcMain, rawDeps.getMainWindow),
  }
  registerExtensionUiHandlers(
    deps.ipcMain,
    (response) => deps.getRemoteHost()?.resolveExtensionUiFromRenderer(response) ?? 'relay'
  )
  registerProviderHandlers(deps.ipcMain)
  registerUpdateIpc({
    ipcMain: deps.ipcMain,
    getMainWindow: deps.getMainWindow,
    getAppInfo,
    checkPiUpdate,
    installPiUpdate,
    checkForAppUpdate,
    openReleasePage,
    quitAndInstall,
    readChangelog,
  })
  registerPtyIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace(),
    hasPtyHost: deps.hasPtyHost,
    getPtyHost: deps.getPtyHost,
  })
  registerPreferencesIpc({
    ipcMain: deps.ipcMain,
    getPref: (key) => deps.getSessionIndex()?.getPref(key) ?? null,
    setPref: (key, value) => deps.getSessionIndex()?.setPref(key, value),
  })
  registerRemoteIpc({
    ipcMain: deps.ipcMain,
    getHost: deps.getRemoteHost,
    getPref: (key) => deps.getSessionIndex()?.getPref(key) ?? null,
    setPref: (key, value) => deps.getSessionIndex()?.setPref(key, value),
  })
  registerSoundIpc({ ipcMain: deps.ipcMain, playSoundEffectId })
  registerWorkbenchIpc({
    ipcMain: deps.ipcMain,
    getWorkbenchContext,
    updateTerminalOutput,
    updateVisibleFile,
  })
  registerAgentReviewIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => threadCwdRegistry.resolveSafe(),
  })
  registerGitIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => threadCwdRegistry.resolveSafe(),
    getDeferredWorkspace: sessionHost.getDeferredWorkspace,
    getGitHost: deps.getGitHost,
    restartGitMonitoring: deps.restartGitMonitoring,
    filterBlockedPaths,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
    getCommitAgentContext: () => getCommitAgentContext(deps.getSessionIndex()),
  })
  registerFileIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace(),
    getMainWindow: deps.getMainWindow,
    getGitHost: deps.getGitHost,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
  })
  registerSettingsIpc({
    ipcMain: deps.ipcMain,
    getAgentDir,
    getCwd: () => threadCwdRegistry.resolveSafe(),
    getSettings,
    saveSettings: writeSettings,
    createRequestId: deps.createRequestId,
    requestSidecar: deps.requestSidecar,
    sendSidecar: deps.sendSidecar,
    useSdkSidecar: sessionHost.isSdkRuntimeSelected,
  })
  registerSearchIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace(),
    ensureFffInitialized: deps.ensureFffInitialized,
  })
  registerResourcesIpc({
    ipcMain: deps.ipcMain,
    activeWorkspacePath: sessionHost.activeWorkspacePath,
    createRequestId: sessionHost.createRequestId,
    requestSidecar: async (message) => sessionHost.requirePiSidecar().request(message),
    isWorkspaceTrusted: (cwd) => deps.getSessionIndex()?.isWorkspaceTrusted(cwd) ?? false,
    getCwd: () => threadCwdRegistry.resolveSafe(),
    getDurableMainHost: sessionHost.getDurableMainHost,
    useSdkSidecar: sessionHost.isSdkRuntimeSelected,
  })
  registerConversationViewIpc({
    ipcMain: deps.ipcMain,
    getDurableMainHost: sessionHost.getDurableMainHost,
  })
  registerCustomizationsIpc({
    ipcMain: deps.ipcMain,
    getAgentDir,
    getCwd: () => threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace(),
    getCustomizationsHost: deps.getCustomizationsHost,
    isWorkspaceTrusted: (cwd) => deps.getSessionIndex()?.isWorkspaceTrusted(cwd) ?? false,
    getActiveRuntime: () => sessionHost.getSessionState()?.runtime,
    getRuntimePreference: () => deps.getSessionIndex()?.getPref(RUNTIME_PREF_KEY),
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
  })
  const useDurableForActive = (): boolean => {
    const rt = sessionHost.getSessionState()?.runtime
    return (
      sessionHost.getDurableMainHost() !== null &&
      (rt ? rt === 'durable' : !sessionHost.isSdkRuntimeSelected())
    )
  }
  const dispatchSend = (message: SidecarCommand): void => {
    if (useDurableForActive()) {
      sessionHost.getDurableMainHost()?.sendCommand(message)
      return
    }
    if (message.type === 'prompt') {
      sessionHost.ensurePiSidecarStarted().send(message)
      return
    }
    sessionHost.requirePiSidecar().send(message)
  }
  const dispatchRequest = async <T extends SidecarMessage>(
    message: SidecarCommand & { requestId: string }
  ): Promise<T> => {
    const durable = useDurableForActive() ? sessionHost.getDurableMainHost() : null
    if (durable) return durable.requestCommand<T>(message)
    return sessionHost.requirePiSidecar().request<T>(message)
  }
  registerSessionsIpc({
    ipcMain: deps.ipcMain,
    getMainWindow: deps.getMainWindow,
    getAgentDir,
    outputBuffer: deps.outputBuffer,
    startSession: sessionHost.startSession,
    emitSessionError,
    ensureActiveSession: sessionHost.ensureActiveSession,
    getSessionState: sessionHost.getSessionState,
    getSessionIndex: deps.getSessionIndex,
    getDurableMainHost: sessionHost.getDurableMainHost,
    activeWorkspacePath: sessionHost.activeWorkspacePath,
    createRequestId: sessionHost.createRequestId,
    sendSidecar: dispatchSend,
    requestSidecar: dispatchRequest,
    buildWorkbenchContextPrefix,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
    refreshSessionIndex: sessionHost.refreshSessionIndex,
    normalizeSessionReady: sessionHost.normalizeSessionReady,
    applySessionValues: sessionHost.applySessionValues,
    suspendSessionValues: sessionHost.suspendSessionValues,
    restoreSessionValues: sessionHost.restoreSessionValues,
  })
  registerWorkspacesIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace(),
    getGitHost: deps.getGitHost,
    getSessionIndex: deps.getSessionIndex,
    getCustomizationsHost: deps.getCustomizationsHost,
    getAgentDir,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
  })
  registerSessionArchiveIpc({
    ipcMain: deps.ipcMain,
    getAgentDir,
    getSessionIndex: deps.getSessionIndex,
    getDurableMainHost: sessionHost.getDurableMainHost,
    getActiveSessionFile: () => sessionHost.getSessionState()?.sessionFile ?? null,
    getActiveCwd: () => threadCwdRegistry.resolveSafe(),
    startSession: sessionHost.startSession,
    refreshSessionIndex: sessionHost.refreshSessionIndex,
    emitOutputLine: deps.emitOutputLine,
  })
  registerThemeIpc(deps.ipcMain)
  registerDiagnosticsIpc({
    ipcMain: deps.ipcMain,
    getSessionState: sessionHost.getSessionState,
    getDeferredWorkspace: sessionHost.getDeferredWorkspace,
    getSessionIndex: deps.getSessionIndex,
    getCustomizationsHost: deps.getCustomizationsHost,
    getGitHost: deps.getGitHost,
    getPiSidecarHost: sessionHost.getPiSidecarHost,
  })
}
