import type { BrowserWindow, IpcMain } from 'electron'
import type { OutputLine } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type * as GitHost from '../git/gitHost'
import { registerGitIpc } from '../git/ipc'
import { registerExtensionUiHandlers } from '../pi/extensionUiHost'
import { registerProviderHandlers } from '../pi/providerHost'
import type { SidecarCommand, SidecarMessage } from '../pi/hostProtocol'
import { checkPiUpdate, installPiUpdate } from '../pi/updater'
import type * as CustomizationsHost from '../services/customizations'
import { emitSessionError, playSoundEffectId } from '../services/notificationHost'
import type { PermissionStore } from '../services/permissionStore'
import { registerHtmlPreviewIpc } from '../services/previewProtocol'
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
import { registerActivityIpc } from '../session/activityIpc'
import { registerSessionsIpc } from '../session/ipc'
import { registerNotificationIpc } from '../session/notificationIpc'
import type { NotificationStore } from '../session/notificationStore'
import * as sessionHost from '../session/sessionHost'
import type { RemoteTargetStore } from '../session/remoteTargetStore'
import type { SessionIndexStore } from '../session/sessionIndex'
import { threadCwdRegistry } from '../session/threadCwd'
import { registerAgentReviewIpc } from './agentReview'
import { registerArchiveIpc } from './archive'
import { getCommitAgentContext } from './commitContext'
import { registerBrowserIpc } from './browser'
import { registerConversationViewIpc } from './conversationView'
import { registerCustomizationsIpc } from './customizations'
import { registerDiagnosticsIpc } from './diagnostics'
import { registerFileIpc } from './files'
import { registerPermissionsIpc } from './permissions'
import { registerPreferencesIpc } from './preferences'
import { registerPtyIpc } from './pty'
import { registerRemoteTargetsIpc } from './remoteTargets'
import { registerResourcesIpc } from './resources'
import { createAuthorizedIpcMain } from './safeIpc'
import { registerSearchIpc } from './search'
import { registerSettingsIpc } from './settings'
import { registerSideQuestionIpc } from './sideQuestion'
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
  getPermissionStore?: () => PermissionStore | null
  getNotificationStore?: () => NotificationStore | null
  emitNotificationsChanged?: () => Promise<void> | void
  getRemoteTargetStore?: () => RemoteTargetStore | null
  getRemoteHost: () => RemoteHost | null
  getCustomizationsHost: () => Promise<typeof CustomizationsHost>
  getGitHost: () => Promise<typeof GitHost>
  restartGitMonitoring: (cwd: string) => Promise<void>
  hasPtyHost: () => boolean
  getPtyHost: () => Promise<PtyHostInstance>
  confirmHighRiskMutation: (options: {
    title: string
    message: string
    detail: string
    localOnly?: boolean
  }) => Promise<boolean>
  emitOutputLine: (line: OutputLine) => void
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
  registerProviderHandlers(deps.ipcMain, {
    isWorkspaceTrusted: (cwd) => deps.getSessionIndex()?.isWorkspaceTrusted(cwd) ?? false,
  })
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
    getDurableMainHost: sessionHost.getDurableMainHost,
  })
  registerPreferencesIpc({
    ipcMain: deps.ipcMain,
    getMainWindow: deps.getMainWindow,
    getEgressProxy: () => sessionHost.getDurableMainHost()?.egressProxy ?? null,
    getPref: (key) => deps.getSessionIndex()?.getPref(key) ?? null,
    setPref: (key, value) => deps.getSessionIndex()?.setPref(key, value),
  })
  registerPermissionsIpc({
    ipcMain: deps.ipcMain,
    getMainWindow: deps.getMainWindow,
    getPermissionStore: deps.getPermissionStore ?? (() => null),
    getDurableMainHost: sessionHost.getDurableMainHost,
    getActiveCwd: () => threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace(),
    isNetworkEgressEnabled: () =>
      sessionHost.getDurableMainHost()?.egressProxy.isEnabled() ?? false,
  })
  registerRemoteIpc({
    ipcMain: deps.ipcMain,
    getHost: deps.getRemoteHost,
    getPref: (key) => deps.getSessionIndex()?.getPref(key) ?? null,
    setPref: (key, value) => deps.getSessionIndex()?.setPref(key, value),
  })
  registerRemoteTargetsIpc({
    ipcMain: deps.ipcMain,
    getRemoteTargetStore: deps.getRemoteTargetStore ?? (() => null),
    getDurableMainHost: sessionHost.getDurableMainHost,
    refreshSessionIndex: sessionHost.refreshSessionIndex,
  })
  registerSoundIpc({ ipcMain: deps.ipcMain, playSoundEffectId })
  registerWorkbenchIpc({
    ipcMain: deps.ipcMain,
    getWorkbenchContext,
    updateTerminalOutput,
    updateVisibleFile,
  })
  const localOnly = (cwd: string | null): string | null =>
    cwd && !isRemoteWorkspaceKey(cwd) ? cwd : null
  registerAgentReviewIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => localOnly(threadCwdRegistry.resolveSafe()),
    getSessionKey: () => sessionHost.getSessionState()?.sessionFile ?? null,
  })
  registerSideQuestionIpc({
    ipcMain: deps.ipcMain,
    getDurableMainHost: sessionHost.getDurableMainHost,
    getActiveCwd: () => threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace(),
    getActiveSessionFile: () => sessionHost.getSessionState()?.sessionFile ?? null,
    getAgentDir,
  })
  registerGitIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => localOnly(threadCwdRegistry.resolveSafe()),
    getDeferredWorkspace: () => localOnly(sessionHost.getDeferredWorkspace()),
    getActiveWorkspace: () => threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace(),
    getDurableMainHost: sessionHost.getDurableMainHost,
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
    getDurableMainHost: sessionHost.getDurableMainHost,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
  })
  registerHtmlPreviewIpc(deps.ipcMain)
  registerBrowserIpc({ ipcMain: deps.ipcMain, getMainWindow: deps.getMainWindow })
  registerSettingsIpc({
    ipcMain: deps.ipcMain,
    getAgentDir,
    getCwd: () => localOnly(threadCwdRegistry.resolveSafe()),
    isWorkspaceTrusted: (cwd) => deps.getSessionIndex()?.isWorkspaceTrusted(cwd) ?? false,
    getSettings,
    saveSettings: writeSettings,
  })
  registerSearchIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => localOnly(threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace()),
    getWorkspaceKey: () => threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace(),
    getDurableMainHost: sessionHost.getDurableMainHost,
  })
  registerResourcesIpc({
    ipcMain: deps.ipcMain,
    activeWorkspacePath: sessionHost.activeWorkspacePath,
    getCwd: () => threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace(),
    getAgentDir,
    isWorkspaceTrusted: (cwd) => deps.getSessionIndex()?.isWorkspaceTrusted(cwd) ?? false,
    getDurableMainHost: sessionHost.getDurableMainHost,
  })
  registerConversationViewIpc({
    ipcMain: deps.ipcMain,
    getDurableMainHost: sessionHost.getDurableMainHost,
  })
  registerActivityIpc({
    ipcMain: deps.ipcMain,
    getDurableMainHost: sessionHost.getDurableMainHost,
  })
  registerNotificationIpc({
    ipcMain: deps.ipcMain,
    getNotificationStore: deps.getNotificationStore ?? (() => null),
    onChanged: deps.emitNotificationsChanged,
  })
  registerCustomizationsIpc({
    ipcMain: deps.ipcMain,
    getAgentDir,
    getCwd: () => localOnly(threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace()),
    getCustomizationsHost: deps.getCustomizationsHost,
    getDurableMainHost: sessionHost.getDurableMainHost,
    isWorkspaceTrusted: (cwd) => deps.getSessionIndex()?.isWorkspaceTrusted(cwd) ?? false,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
  })
  const dispatchSend = (message: SidecarCommand): void => {
    sessionHost.getDurableMainHost()?.sendCommand(message)
  }
  const dispatchRequest = async <T extends SidecarMessage>(
    message: SidecarCommand & { requestId: string }
  ): Promise<T> => {
    const durable = sessionHost.getDurableMainHost()
    if (!durable) throw new Error('Durable runtime host is not initialized')
    return durable.requestCommand<T>(message)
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
    getDurableMainHost: sessionHost.getDurableMainHost,
    getSessionIndex: deps.getSessionIndex,
    getCustomizationsHost: deps.getCustomizationsHost,
    getAgentDir,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
  })
  registerArchiveIpc({
    ipcMain: deps.ipcMain,
    getSessionIndex: deps.getSessionIndex,
    emitNotificationsChanged: deps.emitNotificationsChanged,
    emitOutputLine: deps.emitOutputLine,
  })
  registerThemeIpc({
    ipcMain: deps.ipcMain,
    getAgentDir,
    getCwd: () => localOnly(threadCwdRegistry.resolveSafe() ?? sessionHost.getDeferredWorkspace()),
  })
  registerDiagnosticsIpc({
    ipcMain: deps.ipcMain,
    getSessionState: sessionHost.getSessionState,
    getDeferredWorkspace: sessionHost.getDeferredWorkspace,
    getSessionIndex: deps.getSessionIndex,
    getCustomizationsHost: deps.getCustomizationsHost,
    getGitHost: deps.getGitHost,
  })
}
