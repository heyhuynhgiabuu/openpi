import { app, type IpcMain } from 'electron'
import type { z } from 'zod'
import { diagnosticsBundleSchema, IPC, networkProxyStatusSchema } from '../../src/lib/ipc'
import type * as GitHost from '../git/gitHost'
import type * as CustomizationsHost from '../services/customizations'
import { buildDiagnosticsBundle } from '../services/diagnosticsBuilder'
import { getNetworkProxyStatus } from '../services/networkProxy'
import { getAgentDir, getAppInfo } from '../services/shellEnv'
import type { SessionState } from '../session/sessionHost'
import type { SessionIndexStore } from '../session/sessionIndex'

interface DiagnosticsIpcDeps {
  ipcMain: IpcMain
  getSessionState: () => SessionState | null
  getDeferredWorkspace: () => string | null
  getSessionIndex: () => SessionIndexStore | null
  getCustomizationsHost: () => Promise<typeof CustomizationsHost>
  getGitHost: () => Promise<typeof GitHost>
}

export function registerDiagnosticsIpc(deps: DiagnosticsIpcDeps): void {
  deps.ipcMain.handle(
    IPC.GET_DIAGNOSTICS_BUNDLE,
    async (): Promise<z.infer<typeof diagnosticsBundleSchema>> => {
      const sessionState = deps.getSessionState()
      const cwd = sessionState?.cwd ?? deps.getDeferredWorkspace() ?? null
      const [{ discoverCustomizations }, gitHost] = await Promise.all([
        deps.getCustomizationsHost(),
        deps.getGitHost(),
      ])
      return buildDiagnosticsBundle({
        dataDir: app.getPath('userData'),
        agentDir: getAgentDir(),
        appInfo: getAppInfo(),
        runtime: {
          electron: process.versions.electron,
          node: process.versions.node,
          chrome: process.versions.chrome,
          platform: process.platform,
          arch: process.arch,
          isPackaged: app.isPackaged,
        },
        workspace: {
          cwd,
          deferredWorkspace: deps.getDeferredWorkspace(),
          activeSessionFile: sessionState?.sessionFile ?? null,
          activeSessionId: sessionState?.sessionId ?? null,
        },
        sidecar: {
          hostCreated: false,
          activeSession: sessionState !== null,
        },
        isWorkspaceTrusted: (dir) => deps.getSessionIndex()?.isWorkspaceTrusted(dir) ?? false,
        getNetworkProxyStatus,
        extraRedactionRoots: [{ from: app.getPath('home'), to: '~' }],
        discoverCustomizationsFn: discoverCustomizations,
        getGitStatusFn: gitHost.getGitStatus,
      })
    }
  )
  deps.ipcMain.handle(IPC.GET_NETWORK_PROXY_STATUS, (): z.infer<typeof networkProxyStatusSchema> =>
    networkProxyStatusSchema.parse(getNetworkProxyStatus())
  )
}
