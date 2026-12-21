import type { OpenPiAPI } from '../../../electron/preload'
import type { AppUpdateStatus, WorkbenchContextPayload } from '../ipc'

const noop = () => {}
const noopUnsub = () => noop
const unavailable = (label: string) => async () => {
  throw new Error(`${label} is not available in Web mode yet`)
}

const IDLE_UPDATE: AppUpdateStatus = {
  state: 'idle',
  currentVersion: '',
  latestVersion: null,
  releaseUrl: null,
  checkedAt: null,
  error: null,
}

const EMPTY_CONTEXT: WorkbenchContextPayload = {
  visibleFile: null,
  visibleFileAbs: null,
  terminalOutput: null,
}

export function createWebDesktopStubs() {
  return {
    sendPrompt: unavailable('Legacy prompt channel'),
    saveMcpServer: unavailable('MCP server management'),
    updateMcpServer: unavailable('MCP server management'),
    removeMcpServer: unavailable('MCP server management'),
    reloadMcp: unavailable('MCP reload'),
    signInMcpServer: unavailable('MCP OAuth'),
    cancelMcpSignIn: unavailable('MCP OAuth'),
    signOutMcpServer: unavailable('MCP OAuth'),
    loginProvider: unavailable('Interactive provider OAuth login'),
    cancelProviderLogin: async () => undefined,
    logoutProvider: unavailable('Provider OAuth logout'),
    resolveProviderPrompt: unavailable('Provider OAuth prompt'),
    onProviderLoginEvent: noopUnsub,
    listSkills: async () => [],
    getTaskAgents: async () => [],
    listSubagentPresets: async () => [],
    readSkillFile: async () => null,
    getDiagnosticsBundle: unavailable('Diagnostics export'),
    getNetworkProxyStatus: async () => ({
      mode: 'system' as const,
      proxyRules: null,
      proxyBypassRules: null,
      envSources: [],
      warnings: [],
    }),
    exportSessionBundle: unavailable('Session bundle export'),
    revealFile: unavailable('Reveal in file manager'),
    setHtmlPreview: unavailable('Sandboxed HTML preview'),
    disposeHtmlPreview: async () => undefined,
    playSoundEffect: async () => undefined,
    checkPiUpdate: async () => ({
      currentVersion: '',
      latestVersion: null,
      packageName: null,
      updateAvailable: false,
      checkedAt: new Date().toISOString(),
      error: 'Updates are managed on the daemon host.',
    }),
    installPiUpdate: unavailable('Pi update install'),
    getDefaultProjectTrust: async () => 'ask' as const,
    setDefaultProjectTrust: unavailable('Default project trust'),
    getOutputBuffer: async () => [],
    onOutputAppend: noopUnsub,
    getChangelog: async () => null,
    onRemoteSessionStatus: noopUnsub,
    onRemoteSessionUpdate: noopUnsub,
    onArtifactUpdate: noopUnsub,
    onFileFindShortcut: noopUnsub,
    onSessionError: noopUnsub,
    remoteStatus: async () => ({
      enabled: false,
      port: null,
      controlEnabled: false,
      devices: [],
    }),
    remoteSetEnabled: unavailable('Remote host controls'),
    remoteSetControlEnabled: unavailable('Remote host controls'),
    remoteBeginPairing: unavailable('Remote pairing'),
    remoteCancelPairing: async () => undefined,
    remoteRevokeDevice: unavailable('Device revocation'),
    listRemoteTargets: async () => [],
    saveRemoteTarget: unavailable('SSH targets'),
    deleteRemoteTarget: unavailable('SSH targets'),
    scanSshHostKey: unavailable('SSH host scan'),
    acceptSshHostKey: unavailable('SSH host key'),
    forgetSshHostKey: unavailable('SSH host key'),
    testSshTarget: unavailable('SSH test'),
    addRemoteWorkspace: unavailable('SSH workspace'),
    sideQuestion: {
      ask: unavailable('Side question'),
      abort: async () => ({ aborted: false }),
      onEvent: noopUnsub,
    },
    appUpdate: {
      check: async () => IDLE_UPDATE,
      openRelease: async () => undefined,
      install: unavailable('App update'),
      onStatus: noopUnsub,
    },
    workbenchContext: {
      update: noop,
      get: async () => EMPTY_CONTEXT,
      onChange: noopUnsub,
    },
    browser: {
      browserNavigate: unavailable('In-app browser'),
      browserHistory: async () => undefined,
      browserSetBounds: noop,
      browserSetDevice: async () => undefined,
      browserSetMuted: async () => undefined,
      browserDevTools: unavailable('In-app browser'),
      browserClose: async () => undefined,
      browserCapture: unavailable('In-app browser'),
      browserPickStart: unavailable('In-app browser'),
      browserPickCancel: async () => undefined,
      onBrowserPickResult: noopUnsub,
      onBrowserPickState: noopUnsub,
      onBrowserState: noopUnsub,
      browserAgentStop: async () => undefined,
      browserConsoleErrors: unavailable('In-app browser'),
      browserAgentGetState: unavailable('In-app browser'),
      onBrowserAgentState: noopUnsub,
      onBrowserShortcut: noopUnsub,
    },
  } satisfies Partial<OpenPiAPI>
}
