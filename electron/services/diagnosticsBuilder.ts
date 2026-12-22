import os from 'node:os'
import path from 'node:path'
import type { z } from 'zod'
import { safeFileStats } from '../../daemon/hostConfig'
import { diagnosticsBundleSchema } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type * as GitHost from '../git/gitHost'
import type * as CustomizationsHost from './customizations'
import {
  redactNetworkStatusForDiagnostics,
  resolveNetworkProxyFromEnv,
  type NetworkProxyStatus,
} from './networkProxyRules'
import { redactPaths } from './redactPaths'
import { redactObject } from './secretRedact'

export interface DiagnosticsBuilderInput {
  readonly dataDir: string
  readonly agentDir: string
  readonly appInfo: Record<string, unknown>
  readonly runtime: Record<string, unknown>
  readonly workspace: {
    readonly cwd: string | null
    readonly deferredWorkspace: string | null
    readonly activeSessionFile: string | null
    readonly activeSessionId: string | null
  }
  readonly sidecar: Record<string, unknown>
  readonly isWorkspaceTrusted: (cwd: string) => boolean
  readonly getNetworkProxyStatus?: () => NetworkProxyStatus
  readonly extraRedactionRoots?: ReadonlyArray<{ from: string; to: string }>
  readonly discoverCustomizationsFn?: typeof CustomizationsHost.discoverCustomizations
  readonly loadDiscoverCustomizations?: () => Promise<
    typeof CustomizationsHost.discoverCustomizations
  >
  readonly getGitStatusFn?: typeof GitHost.getGitStatus
  readonly loadGitStatus?: () => Promise<typeof GitHost.getGitStatus>
  readonly notes?: readonly string[]
}

export async function buildDiagnosticsBundle(
  input: DiagnosticsBuilderInput
): Promise<z.infer<typeof diagnosticsBundleSchema>> {
  const { cwd } = input.workspace
  const localCwd = cwd && !isRemoteWorkspaceKey(cwd) ? cwd : null
  const dbPath = path.join(input.dataDir, 'openpi.sqlite')
  const trusted = cwd ? input.isWorkspaceTrusted(cwd) : false
  const notes = input.notes ?? [
    'Secrets and sensitive paths are redacted on the host before this bundle reaches the client.',
    'Provider credentials are not read or exported by OpenPi.',
  ]

  let resources: Record<string, unknown> | null = null
  try {
    if (localCwd) {
      const discover =
        input.discoverCustomizationsFn ?? (await input.loadDiscoverCustomizations?.())
      if (discover) {
        resources = await discover({
          cwd: localCwd,
          agentDir: input.agentDir,
          workspaceTrusted: trusted,
          runtime: 'durable',
        })
      }
    }
  } catch (err) {
    resources = { error: err instanceof Error ? err.message : String(err) }
  }

  let git: Record<string, unknown> | null = null
  try {
    if (localCwd) {
      const getStatus = input.getGitStatusFn ?? (await input.loadGitStatus?.())
      if (getStatus) {
        git = await getStatus(localCwd)
      }
    }
  } catch (err) {
    git = { error: err instanceof Error ? err.message : String(err) }
  }

  const networkStatus = input.getNetworkProxyStatus
    ? input.getNetworkProxyStatus()
    : resolveNetworkProxyFromEnv().status

  const bundle = diagnosticsBundleSchema.parse({
    generatedAt: new Date().toISOString(),
    app: input.appInfo,
    runtime: input.runtime,
    workspace: {
      cwd,
      deferredWorkspace: input.workspace.deferredWorkspace,
      activeSessionFile: input.workspace.activeSessionFile,
      activeSessionId: input.workspace.activeSessionId,
      trusted,
    },
    sidecar: input.sidecar,
    resources,
    git,
    database: {
      main: safeFileStats(dbPath),
      wal: safeFileStats(`${dbPath}-wal`),
      shm: safeFileStats(`${dbPath}-shm`),
    },
    network: redactNetworkStatusForDiagnostics(networkStatus),
    notes: [...notes],
  })

  const redactionRoots = [
    { from: input.dataDir, to: '$OPENPI_USER_DATA' },
    { from: input.agentDir, to: '$PI_AGENT_DIR' },
    { from: cwd ?? '', to: '$WORKSPACE' },
    { from: os.homedir(), to: '~' },
    ...(input.extraRedactionRoots ?? []),
  ]
  return diagnosticsBundleSchema.parse(redactPaths(redactObject(bundle), redactionRoots))
}
