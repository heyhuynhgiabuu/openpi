import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  customProviderSchema,
  removeCustomProviderSchema,
  saveWebSearchConfigRequestSchema,
  setProviderKeySchema,
} from '../../src/lib/ipc'
import {
  customProviderEntry,
  type ModelsJsonProviderEntry,
} from '../../electron/pi/customProviderEntry'
import { discoverCustomizations } from '../../electron/services/customizations'
import type { ConfigRpcDeps } from './configMethods'
import { listThemeFiles, readThemeTokensFromRoots } from './themeReader'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'
import { validateLocalWorkspacePath } from '../workspaceGuard'

const modelsJsonProviderEntrySchema = z
  .object({
    name: z.string().optional(),
    baseUrl: z.string().optional(),
    apiKey: z.string().optional(),
    models: z.array(z.unknown()).optional(),
  })
  .passthrough()

const modelsJsonFileSchema = z
  .object({
    providers: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough()

interface ModelsJsonFile {
  providers?: Record<string, ModelsJsonProviderEntry | unknown>
  [key: string]: unknown
}

function readModelsJson(agentDir: string): ModelsJsonFile {
  try {
    const file = path.join(agentDir, 'models.json')
    if (!fs.existsSync(file)) return {}
    const parsed = modelsJsonFileSchema.safeParse(JSON.parse(fs.readFileSync(file, 'utf-8')))
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

function writeModelsJson(agentDir: string, data: ModelsJsonFile): void {
  fs.mkdirSync(agentDir, { recursive: true })
  const target = path.join(agentDir, 'models.json')
  const tmp = `${target}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, target)
  } catch (error) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      // Temp file may not exist yet.
    }
    throw error
  }
}

async function resolveOptionalWorkspace(
  deps: ConfigRpcDeps,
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

export function buildProviderAndResourceRpcMethods(
  deps: ConfigRpcDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const read = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'read', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })
  const mutate = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'mutate', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })

  return [
    ['providers.list', read(z.object({}).strict(), () => deps.host.providers.getProviders())],
    ['models.list', read(z.object({}).strict(), () => deps.host.providers.getModels())],
    [
      'providers.customList',
      read(z.object({}).strict(), () => {
        const { providers = {} } = readModelsJson(deps.agentDir)
        const list: Array<{
          id: string
          name: string
          baseUrl: string
          modelCount: number
          hasApiKey: boolean
        }> = []
        for (const [id, rawCfg] of Object.entries(providers)) {
          const parsed = modelsJsonProviderEntrySchema.safeParse(rawCfg)
          if (!parsed.success) continue
          const cfg = parsed.data
          list.push({
            id,
            name: cfg.name ?? id,
            baseUrl: cfg.baseUrl ?? '',
            modelCount: cfg.models?.length ?? 0,
            hasApiKey: Boolean(cfg.apiKey),
          })
        }
        return list
      }),
    ],
    [
      'providers.setKey',
      mutate(setProviderKeySchema, async ({ provider, apiKey }) => {
        await deps.host.providers.setProviderKey(provider, apiKey)
        return { ok: true }
      }),
    ],
    [
      'providers.removeKey',
      mutate(z.object({ provider: z.string().min(1) }).strict(), async ({ provider }) => {
        await deps.host.providers.removeProviderKey(provider)
        return { ok: true }
      }),
    ],
    [
      'providers.previewAuthImport',
      read(z.object({}).strict(), () => deps.host.providers.previewAuthImport()),
    ],
    [
      'providers.importAuthJson',
      mutate(z.object({ overwrite: z.boolean().optional() }).strict(), ({ overwrite }) =>
        deps.host.providers.importAuthJson(overwrite)
      ),
    ],
    [
      'providers.addCustom',
      mutate(customProviderSchema, async (provider) => {
        const modelsJson = readModelsJson(deps.agentDir)
        modelsJson.providers ??= {}
        modelsJson.providers[provider.id] = customProviderEntry(provider)
        writeModelsJson(deps.agentDir, modelsJson)
        await deps.host.providers.reloadCustomProviders()
        return { ok: true }
      }),
    ],
    [
      'providers.removeCustom',
      mutate(removeCustomProviderSchema, async ({ id }) => {
        const modelsJson = readModelsJson(deps.agentDir)
        if (modelsJson.providers) delete modelsJson.providers[id]
        writeModelsJson(deps.agentDir, modelsJson)
        await deps.host.providers.reloadCustomProviders()
        return { ok: true }
      }),
    ],
    [
      'webTools.getConfig',
      read(z.object({}).strict(), async () => {
        const store = await deps.host.getWebSearchStore()
        return { fetchEnabled: true, search: await store.getStatus() }
      }),
    ],
    [
      'webTools.saveConfig',
      mutate(saveWebSearchConfigRequestSchema, async (input) => {
        const store = await deps.host.getWebSearchStore()
        const search = await store.saveConfig(input)
        await deps.host.reloadWebTools()
        return { ok: true, status: { fetchEnabled: true, search } }
      }),
    ],
    [
      'webTools.clearConfig',
      mutate(z.object({}).strict(), async () => {
        const store = await deps.host.getWebSearchStore()
        const search = await store.clear()
        await deps.host.reloadWebTools()
        return { ok: true, status: { fetchEnabled: true, search } }
      }),
    ],
    [
      'themes.list',
      read(z.object({ cwd: z.string().min(1).optional() }).strict(), async ({ cwd }) => {
        const safeCwd = await resolveOptionalWorkspace(deps, cwd)
        return listThemeFiles(deps.agentDir, safeCwd)
      }),
    ],
    [
      'themes.readTokens',
      read(
        z.object({ filePath: z.string().min(1), cwd: z.string().min(1).optional() }).strict(),
        async ({ filePath, cwd }) => {
          const safeCwd = await resolveOptionalWorkspace(deps, cwd)
          return readThemeTokensFromRoots(filePath, deps.agentDir, safeCwd)
        }
      ),
    ],
    [
      'customizations.list',
      read(z.object({ cwd: z.string().min(1).optional() }).strict(), async ({ cwd }) => {
        const safeCwd = await resolveOptionalWorkspace(deps, cwd)
        return discoverCustomizations({
          cwd: safeCwd,
          agentDir: deps.agentDir,
          workspaceTrusted: safeCwd ? deps.sessionIndex.isWorkspaceTrusted(safeCwd) : false,
          runtime: 'durable',
        })
      }),
    ],
  ]
}
