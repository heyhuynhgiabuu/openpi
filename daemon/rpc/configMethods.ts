import { z } from 'zod'
import { saveSettingsSchema } from '../../src/lib/ipc'
import {
  addPermissionRuleInputSchema,
  permissionModeSchema,
  permissionScopeSchema,
} from '../../src/lib/permissionTypes'
import {
  POLICY_PREFERENCES,
  policyPreferenceKeySchema,
  readPolicyPreferences,
} from '../../src/lib/policyPreferences'
import { probeLocalSandbox } from '../../server/services/localSandbox'
import type { PermissionStore } from '../../server/services/permissionStore'
import { getSettings, saveSettings, type PiSettings } from '../../server/services/settingsHost'
import type { DurableMainHost } from '../../server/session/durableMainTypes'
import type { NotificationStore } from '../../server/session/notificationStore'
import type { SessionIndexStore } from '../../server/session/sessionIndex'
import { validateLocalWorkspacePath } from '../workspaceGuard'
import {
  isRegisteredDaemonConversation,
  isRegisteredDurableSession,
} from './registeredConversation'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

export interface ConfigRpcDeps {
  readonly agentDir: string
  readonly dataDir: string
  readonly sessionIndex: SessionIndexStore
  readonly permissionStore: PermissionStore
  readonly notificationStore: NotificationStore
  readonly host: DurableMainHost
  readonly onNotificationsChanged: () => Promise<void>
  readonly onPermissionsChanged: () => void
}

const FORBIDDEN_PREF_PREFIXES = ['remote.', 'durable.', 'policy.', 'web.search.'] as const

function assertAllowedPrefKey(key: string): void {
  if (FORBIDDEN_PREF_PREFIXES.some((prefix) => key.startsWith(prefix))) {
    throw new RpcError(403, 'forbidden_pref_key', 'Host preference is not accessible over RPC')
  }
}

export async function resolveOptionalWorkspace(
  deps: Pick<ConfigRpcDeps, 'dataDir' | 'sessionIndex'>,
  rawCwd: string | undefined
): Promise<string | null> {
  if (!rawCwd) return null
  let canonical: string
  try {
    canonical = validateLocalWorkspacePath(rawCwd, deps.dataDir)
  } catch {
    throw new RpcError(403, 'workspace_not_allowed')
  }
  const list = await deps.sessionIndex.listWorkspaces()
  if (!list.some((ws) => ws.path === canonical)) {
    throw new RpcError(403, 'workspace_not_allowed')
  }
  return canonical
}

export function createRpcBuilders() {
  const read = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'read', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })
  const mutate = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'mutate', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })
  const admin = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'admin', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })
  return { read, mutate, admin }
}

export function buildConfigRpcMethods(deps: ConfigRpcDeps): ReadonlyArray<[string, RpcMethodSpec]> {
  const { read, mutate, admin } = createRpcBuilders()
  const localSandbox = () => probeLocalSandbox({ networkEgress: deps.host.egressProxy.isEnabled() })

  return [
    ['activity.snapshot', read(z.object({}).strict(), () => deps.host.activitySnapshot())],
    [
      'activity.markAllViewed',
      mutate(z.object({}).strict(), () => {
        deps.host.markAllActivityViewed()
        return { ok: true }
      }),
    ],
    [
      'notifications.snapshot',
      read(z.object({}).strict(), () => deps.notificationStore.snapshot()),
    ],
    [
      'notifications.markRead',
      mutate(
        z.object({ ids: z.array(z.number().int().positive()).max(200) }).strict(),
        async ({ ids }) => {
          const updated = await deps.notificationStore.markRead(ids)
          await deps.onNotificationsChanged()
          return { updated }
        }
      ),
    ],
    [
      'notifications.markAllRead',
      mutate(z.object({}).strict(), async () => {
        const updated = await deps.notificationStore.markAllRead()
        await deps.onNotificationsChanged()
        return { updated }
      }),
    ],
    [
      'prefs.get',
      read(z.object({ key: z.string().min(1).max(128) }).strict(), ({ key }) => {
        assertAllowedPrefKey(key)
        return deps.sessionIndex.getPref(key)
      }),
    ],
    [
      'prefs.set',
      admin(
        z.object({ key: z.string().min(1).max(128), value: z.string().max(32_768) }).strict(),
        async ({ key, value }) => {
          assertAllowedPrefKey(key)
          await deps.sessionIndex.setPref(key, value)
          return { ok: true }
        }
      ),
    ],
    [
      'settings.get',
      read(z.object({ cwd: z.string().min(1).optional() }).strict(), async ({ cwd }) => {
        const safeCwd = await resolveOptionalWorkspace(deps, cwd)
        const trusted = safeCwd ? deps.sessionIndex.isWorkspaceTrusted(safeCwd) : false
        return getSettings(deps.agentDir, safeCwd, trusted)
      }),
    ],
    [
      'settings.save',
      admin(
        saveSettingsSchema.extend({ cwd: z.string().min(1).optional() }).strict(),
        async ({ scope, settings, cwd }) => {
          const safeCwd = await resolveOptionalWorkspace(deps, cwd)
          if (scope === 'project' && !safeCwd) {
            throw new RpcError(400, 'workspace_required', 'Project settings require a workspace')
          }
          const trusted = safeCwd ? deps.sessionIndex.isWorkspaceTrusted(safeCwd) : false
          if (scope === 'project' && !trusted) {
            throw new RpcError(403, 'workspace_untrusted', 'Workspace must be trusted')
          }
          saveSettings(scope, settings as PiSettings, deps.agentDir, safeCwd, trusted)
          return { ok: true }
        }
      ),
    ],
    [
      'permissions.getSettings',
      read(z.object({}).strict(), () => ({
        ...deps.permissionStore.getSnapshot(),
        sandbox: localSandbox(),
      })),
    ],
    [
      'permissions.setDefaultMode',
      admin(
        z.object({ scope: permissionScopeSchema, mode: permissionModeSchema }).strict(),
        async ({ scope, mode }) => {
          const snapshot = await deps.permissionStore.setDefaultMode(scope, mode)
          deps.onPermissionsChanged()
          return { ...snapshot, sandbox: localSandbox() }
        }
      ),
    ],
    [
      'permissions.listRules',
      read(z.object({}).strict(), () => deps.permissionStore.getSnapshot().rules),
    ],
    [
      'permissions.addRule',
      admin(addPermissionRuleInputSchema, async (input) => {
        const rule = await deps.permissionStore.addRule(input)
        deps.onPermissionsChanged()
        return rule
      }),
    ],
    [
      'permissions.removeRule',
      admin(z.object({ id: z.string().min(1) }).strict(), async ({ id }) => {
        const removed = await deps.permissionStore.deleteRule(id)
        deps.onPermissionsChanged()
        return removed
      }),
    ],
    [
      'permissions.getConversation',
      read(
        z.object({ conversationId: z.number().int().positive().safe() }).strict(),
        async ({ conversationId }) => {
          if (
            !(await isRegisteredDaemonConversation(deps.sessionIndex, deps.host, conversationId))
          ) {
            throw new RpcError(404, 'not_found')
          }
          const state = await deps.host.getConversationPermissionById(conversationId)
          const gondolinSandbox = await deps.host.getConversationSandboxStatus?.(conversationId)
          return { ...state, sandbox: gondolinSandbox ?? localSandbox() }
        }
      ),
    ],
    [
      'permissions.setConversationMode',
      admin(
        z
          .object({
            conversationId: z.number().int().positive().safe(),
            mode: permissionModeSchema.nullable(),
          })
          .strict(),
        async ({ conversationId, mode }) => {
          if (!(await isRegisteredDurableSession(deps.sessionIndex, conversationId))) {
            throw new RpcError(404, 'not_found')
          }
          const state = await deps.host.setConversationPermissionModeById(conversationId, mode)
          const gondolinSandbox = await deps.host.getConversationSandboxStatus?.(conversationId)
          deps.onPermissionsChanged()
          return { ...state, sandbox: gondolinSandbox ?? localSandbox() }
        }
      ),
    ],
    [
      'permissions.getPolicyPreferences',
      read(z.object({}).strict(), () =>
        readPolicyPreferences((key) => deps.sessionIndex.getPref(key))
      ),
    ],
    [
      'permissions.setPolicyPreference',
      admin(
        z.object({ key: policyPreferenceKeySchema, value: z.boolean() }).strict(),
        async ({ key, value }) => {
          const meta = POLICY_PREFERENCES.find((item) => item.key === key)
          if (!meta) throw new RpcError(400, 'invalid_request', 'Unknown policy preference key')
          await deps.sessionIndex.setPref(meta.storageKey, String(value))
          deps.onPermissionsChanged()
          return readPolicyPreferences((k) => deps.sessionIndex.getPref(k))
        }
      ),
    ],
  ]
}
