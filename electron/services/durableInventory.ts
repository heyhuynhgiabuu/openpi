import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { CustomizationItem, CustomizationsInventory, McpOAuthStatus } from '../../src/lib/ipc'
import { scanDurableResources } from '../pi/durable/resourceScanner'
import {
  dedupeItems,
  discoverExtensionItems,
  itemId,
  mtimeIso,
  riskLevelForType,
} from './customizationHelpers'
import { inspectMcpAndBuiltins } from './mcpStatus'
import { computeWorkspaceTrustManifest } from './workspaceTrustManifest'

function markLegacyExtensionInactive(item: CustomizationItem): CustomizationItem {
  if (item.type !== 'extensions') return item
  const note =
    'Inactive on the durable runtime: CLI .ts extensions are not loaded in Durable-native OpenPi.'
  return {
    ...item,
    enabled: false,
    durableStatus: 'inactive',
    warning: item.warning ? `${item.warning} ${note}` : note,
  }
}

/**
 * Pure filesystem customizations inventory for the durable runtime.
 * Bypasses `DefaultResourceLoader` and `DefaultPackageManager` (no `npm` subprocesses).
 */

const settingsExtensionsSchema = z.object({ extensions: z.array(z.string()).optional() })

function readExtensionsList(filePath: string): string[] {
  if (!existsSync(filePath)) return []
  try {
    const parsed = settingsExtensionsSchema.safeParse(JSON.parse(readFileSync(filePath, 'utf-8')))
    return parsed.success ? (parsed.data.extensions ?? []) : []
  } catch {
    return []
  }
}

export function discoverDurableCustomizationsInventory(options: {
  cwd: string
  agentDir: string
  workspaceTrusted: boolean
  applyPreference: (item: CustomizationItem) => CustomizationItem
  oauthStatuses?: ReadonlyMap<string, McpOAuthStatus>
}): CustomizationsInventory {
  const { cwd, agentDir, workspaceTrusted, applyPreference } = options
  const scanned = scanDurableResources({
    userAgentDir: agentDir,
    workspacePath: cwd,
    projectTrusted: workspaceTrusted,
  })
  const diagnostics = [...scanned.diagnostics]
  const items: CustomizationItem[] = []

  const globalExts = readExtensionsList(path.join(agentDir, 'settings.json'))
  const projectExts = readExtensionsList(path.join(cwd, '.pi', 'settings.json'))
  items.push(
    ...discoverExtensionItems({
      cwd,
      agentDir,
      settingsManager: {
        getGlobalSettings: () => ({ extensions: globalExts }),
        getProjectSettings: () => ({ extensions: projectExts }),
      },
      diagnostics,
      workspaceTrusted,
    })
  )

  for (const skill of scanned.skills) {
    items.push({
      id: itemId('skills', skill.filePath),
      type: 'skills',
      name: skill.name,
      description: skill.description,
      path: skill.filePath,
      scope: skill.scope,
      origin: 'top-level',
      source: skill.source,
      enabled: !skill.slashOnly,
      riskLevel: riskLevelForType('skills'),
      lastModifiedAt: mtimeIso(skill.filePath),
    })
  }

  for (const prompt of scanned.prompts) {
    items.push({
      id: itemId('prompts', prompt.filePath),
      type: 'prompts',
      name: prompt.name,
      description: prompt.description || prompt.argumentHint,
      argumentHint: prompt.argumentHint,
      path: prompt.filePath,
      scope: prompt.scope,
      origin: 'top-level',
      source: prompt.source,
      enabled: true,
      riskLevel: riskLevelForType('prompts'),
      lastModifiedAt: mtimeIso(prompt.filePath),
    })
  }

  for (const theme of scanned.themes) {
    items.push({
      id: itemId('themes', theme.filePath),
      type: 'themes',
      name: theme.name,
      description: theme.filePath,
      path: theme.filePath,
      scope: theme.scope,
      origin: 'top-level',
      source: theme.source,
      enabled: true,
      riskLevel: riskLevelForType('themes'),
      lastModifiedAt: mtimeIso(theme.filePath),
    })
  }

  const finalItems = dedupeItems(items).map(applyPreference).map(markLegacyExtensionInactive)
  const trustManifest = computeWorkspaceTrustManifest(cwd)
  return {
    cwd,
    workspaceTrusted,
    projectTrustItems: trustManifest.summaryItems,
    runtime: 'durable',
    mcpStatus: inspectMcpAndBuiltins({
      agentDir,
      cwd,
      workspaceTrusted,
      runtime: 'durable',
      oauthStatusForUrl: options.oauthStatuses
        ? (url) => options.oauthStatuses?.get(url) ?? 'signed_out'
        : undefined,
    }),
    items: finalItems,
    diagnostics,
  }
}
