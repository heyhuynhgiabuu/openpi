import { z } from 'zod'
import { releaseChannelFor } from '../../daemon/hostConfig'
import { discoverSubagentPresets } from '../../electron/pi/durable/subagentAgents'
import { readHeadlessChangelog } from '../../electron/services/changelogReader'
import { discoverCustomizations } from '../../electron/services/customizations'
import { buildDiagnosticsBundle } from '../../electron/services/diagnosticsBuilder'
import {
  redactNetworkStatusForDiagnostics,
  resolveNetworkProxyFromEnv,
} from '../../electron/services/networkProxyRules'
import { createOpenPiSettingsStore } from '../../electron/services/settingsStore'
import { listTaskAgents } from '../../electron/services/taskAgents'
import { getGitStatus } from '../../electron/git/gitHost'
import { networkProxyStatusSchema, readSkillFileRequestSchema } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { createRpcBuilders, resolveOptionalWorkspace, type ConfigRpcDeps } from './configMethods'
import type { RpcMethodSpec } from './types'

export interface ResourceRpcDeps extends ConfigRpcDeps {
  readonly version: string
}

const optionalCwdSchema = z.object({ cwd: z.string().min(1).optional() }).strict()
const defaultProjectTrustSchema = z.enum(['ask', 'always', 'never'])

async function resolveLocalOrNull(
  deps: ConfigRpcDeps,
  cwd: string | undefined
): Promise<string | null> {
  if (!cwd || isRemoteWorkspaceKey(cwd)) return null
  return resolveOptionalWorkspace(deps, cwd)
}

export function buildResourceRpcMethods(
  deps: ResourceRpcDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const { read, mutate } = createRpcBuilders()

  return [
    [
      'resources.listPromptTemplates',
      read(optionalCwdSchema, async ({ cwd }) => {
        const safeCwd = await resolveLocalOrNull(deps, cwd)
        return deps.host.providers.listPromptTemplates(safeCwd ?? undefined)
      }),
    ],
    [
      'resources.listSkills',
      read(optionalCwdSchema, async ({ cwd }) => {
        const safeCwd = await resolveLocalOrNull(deps, cwd)
        return deps.host.providers.listSkills(safeCwd ?? undefined)
      }),
    ],
    [
      'resources.readSkillFile',
      read(
        readSkillFileRequestSchema.extend({ cwd: z.string().min(1).optional() }).strict(),
        async ({ path: filePath, cwd }) => {
          const safeCwd = await resolveLocalOrNull(deps, cwd)
          return deps.host.providers.readSkillFile(filePath, safeCwd ?? undefined)
        }
      ),
    ],
    [
      'resources.getTaskAgents',
      read(optionalCwdSchema, async ({ cwd }) => {
        const safeCwd = await resolveLocalOrNull(deps, cwd)
        if (!safeCwd) return []
        return listTaskAgents({ agentDir: deps.agentDir, cwd: safeCwd })
      }),
    ],
    [
      'resources.listSubagentPresets',
      read(optionalCwdSchema, async ({ cwd }) => {
        const safeCwd = await resolveLocalOrNull(deps, cwd)
        const trusted = safeCwd ? deps.sessionIndex.isWorkspaceTrusted(safeCwd) : false
        return discoverSubagentPresets({
          userAgentDir: deps.agentDir,
          workspacePath: safeCwd,
          projectTrusted: trusted,
        })
          .map((preset) => ({
            name: preset.name,
            description: preset.description,
            scope: preset.scope,
            readonly: preset.readonly,
            hidden: preset.hidden === true,
            proactive: preset.proactive === true,
            frontmatterModels: (preset.modelSpecs ?? []).map((spec) =>
              spec.thinking ? { model: spec.model, thinking: spec.thinking } : { model: spec.model }
            ),
            thinking: preset.thinking ?? null,
          }))
          .sort((a, b) => a.name.localeCompare(b.name))
      }),
    ],
    [
      'settings.getDefaultProjectTrust',
      read(z.object({}).strict(), () =>
        createOpenPiSettingsStore({ agentDir: deps.agentDir }).getDefaultProjectTrust()
      ),
    ],
    [
      'settings.setDefaultProjectTrust',
      mutate(
        z.object({ defaultProjectTrust: defaultProjectTrustSchema }).strict(),
        ({ defaultProjectTrust }) => {
          createOpenPiSettingsStore({ agentDir: deps.agentDir }).setDefaultProjectTrust(
            defaultProjectTrust
          )
          return { ok: true }
        }
      ),
    ],
    ['app.getChangelog', read(z.object({}).strict(), () => readHeadlessChangelog())],
    [
      'diagnostics.getNetworkProxyStatus',
      read(z.object({}).strict(), () =>
        networkProxyStatusSchema.parse(
          redactNetworkStatusForDiagnostics(resolveNetworkProxyFromEnv().status)
        )
      ),
    ],
    [
      'diagnostics.getBundle',
      read(optionalCwdSchema, async ({ cwd }) => {
        const safeCwd = await resolveLocalOrNull(deps, cwd)
        return buildDiagnosticsBundle({
          dataDir: deps.dataDir,
          agentDir: deps.agentDir,
          appInfo: {
            name: 'OpenPi',
            version: deps.version,
            releaseChannel: releaseChannelFor(deps.version),
          },
          runtime: {
            node: process.versions.node,
            platform: process.platform,
            arch: process.arch,
            isPackaged: false,
          },
          workspace: {
            cwd: safeCwd,
            deferredWorkspace: null,
            activeSessionFile: null,
            activeSessionId: null,
          },
          sidecar: {
            hostCreated: false,
            activeSession: false,
            daemon: true,
          },
          isWorkspaceTrusted: (dir) => deps.sessionIndex.isWorkspaceTrusted(dir),
          getNetworkProxyStatus: () => resolveNetworkProxyFromEnv().status,
          discoverCustomizationsFn: discoverCustomizations,
          getGitStatusFn: getGitStatus,
        })
      }),
    ],
  ]
}
