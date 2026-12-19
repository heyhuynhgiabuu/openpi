import os from 'node:os'
import path from 'node:path'
import { app, type IpcMain } from 'electron'
import type { z } from 'zod'
import { diagnosticsBundleSchema, IPC, networkProxyStatusSchema } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type * as GitHost from '../git/gitHost'
import type * as CustomizationsHost from '../services/customizations'
import { getNetworkProxyStatus } from '../services/networkProxy'
import { redactNetworkStatusForDiagnostics } from '../services/networkProxyRules'
import { redactPaths } from '../services/redactPaths'
import { redactObject } from '../services/secretRedact'
import { getAgentDir, getAppInfo, safeFileStats } from '../services/shellEnv'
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

function redactDiagnosticPaths(value: unknown, workspacePath?: string | null): unknown {
  return redactPaths(redactObject(value), [
    { from: app.getPath('userData'), to: '$OPENPI_USER_DATA' },
    { from: getAgentDir(), to: '$PI_AGENT_DIR' },
    { from: workspacePath ?? '', to: '$WORKSPACE' },
    { from: os.homedir(), to: '~' },
    { from: app.getPath('home'), to: '~' },
  ])
}

async function buildDiagnosticsBundle(
  deps: DiagnosticsIpcDeps
): Promise<z.infer<typeof diagnosticsBundleSchema>> {
  const sessionState = deps.getSessionState()
  const cwd = sessionState?.cwd ?? deps.getDeferredWorkspace() ?? null
  const localCwd = cwd && !isRemoteWorkspaceKey(cwd) ? cwd : null
  const dbPath = path.join(app.getPath('userData'), 'openpi.sqlite')
  const notes = [
    'Secrets and sensitive paths are redacted in Electron main before this bundle reaches the renderer.',
    'Pi ModelRuntime-owned provider credentials are not read or exported by OpenPi.',
  ]

  let resources: Record<string, unknown> | null = null
  try {
    if (localCwd) {
      const { discoverCustomizations } = await deps.getCustomizationsHost()
      resources = await discoverCustomizations({
        cwd: localCwd,
        agentDir: getAgentDir(),
        workspaceTrusted: deps.getSessionIndex()?.isWorkspaceTrusted(localCwd) ?? false,
        runtime: 'durable',
      })
    }
  } catch (err) {
    resources = { error: err instanceof Error ? err.message : String(err) }
  }

  let git: Record<string, unknown> | null = null
  try {
    if (localCwd) {
      const gitHost = await deps.getGitHost()
      git = await gitHost.getGitStatus(localCwd)
    }
  } catch (err) {
    git = { error: err instanceof Error ? err.message : String(err) }
  }

  const bundle = diagnosticsBundleSchema.parse({
    generatedAt: new Date().toISOString(),
    app: getAppInfo(),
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
      trusted: cwd ? (deps.getSessionIndex()?.isWorkspaceTrusted(cwd) ?? false) : false,
    },
    sidecar: {
      hostCreated: false,
      activeSession: sessionState !== null,
    },
    resources,
    git,
    database: {
      main: safeFileStats(dbPath),
      wal: safeFileStats(`${dbPath}-wal`),
      shm: safeFileStats(`${dbPath}-shm`),
    },
    network: redactNetworkStatusForDiagnostics(getNetworkProxyStatus()),
    notes,
  })

  return diagnosticsBundleSchema.parse(redactDiagnosticPaths(bundle, cwd))
}

export function registerDiagnosticsIpc(deps: DiagnosticsIpcDeps): void {
  deps.ipcMain.handle(
    IPC.GET_DIAGNOSTICS_BUNDLE,
    async (): Promise<z.infer<typeof diagnosticsBundleSchema>> => buildDiagnosticsBundle(deps)
  )
  deps.ipcMain.handle(IPC.GET_NETWORK_PROXY_STATUS, (): z.infer<typeof networkProxyStatusSchema> =>
    networkProxyStatusSchema.parse(getNetworkProxyStatus())
  )
}
