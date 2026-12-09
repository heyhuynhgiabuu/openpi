import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  CustomizationItem,
  CustomizationsInventory,
  PackageOperationResult,
} from '../../src/lib/ipc'
import { packageOperationResultSchema } from '../../src/lib/ipc'
import type { SourceScope } from './customizationHelpers'
import { discoverDurableCustomizationsInventory } from './durableInventory'

type PackageOperationScope = Exclude<SourceScope, 'temporary'>

const PACKAGE_UNSUPPORTED_MESSAGE =
  'Pi npm/git package installation is not supported in Durable-native OpenPi. Manage skills, prompts, and MCP servers directly in ~/.pi/agent/ or .pi/.'

export async function installCustomizationPackage(_options: {
  cwd: string | null
  agentDir: string
  source: string
  scope: PackageOperationScope
}): Promise<PackageOperationResult> {
  return packageOperationResultSchema.parse({ ok: false, output: PACKAGE_UNSUPPORTED_MESSAGE })
}

export async function removeCustomizationPackage(_options: {
  cwd: string | null
  agentDir: string
  source: string
  scope: PackageOperationScope
}): Promise<PackageOperationResult> {
  return packageOperationResultSchema.parse({ ok: false, output: PACKAGE_UNSUPPORTED_MESSAGE })
}

const EXTENSION_PREFERENCES_FILE = 'openpi-extension-preferences.json'

function readExtensionPreferences(agentDir: string): Map<string, boolean> {
  const prefsPath = path.join(agentDir, EXTENSION_PREFERENCES_FILE)
  try {
    const raw = readFileSync(prefsPath, 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return new Map()
    const map = new Map<string, boolean>()
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'boolean') map.set(key, value)
    }
    return map
  } catch {
    return new Map()
  }
}

export function setExtensionEnabled(agentDir: string, id: string, enabled: boolean): void {
  const prefsPath = path.join(agentDir, EXTENSION_PREFERENCES_FILE)
  const prefs = readExtensionPreferences(agentDir)
  prefs.set(id, enabled)
  mkdirSync(agentDir, { recursive: true })
  const obj: Record<string, boolean> = {}
  for (const [key, value] of prefs) obj[key] = value
  writeFileSync(prefsPath, JSON.stringify(obj, null, 2), 'utf-8')
}

function applyExtensionPreference(
  item: CustomizationItem,
  prefs: Map<string, boolean>
): CustomizationItem {
  if (item.type !== 'extensions') return item
  const saved = prefs.get(item.id)
  if (saved !== undefined) return { ...item, enabled: saved }
  return item
}

export async function discoverCustomizations(options: {
  cwd: string | null
  agentDir: string
  workspaceTrusted: boolean
  runtime?: 'sdk' | 'durable'
}): Promise<CustomizationsInventory> {
  const { cwd, agentDir, workspaceTrusted } = options
  if (!cwd) {
    return { cwd: null, workspaceTrusted: false, runtime: 'durable', items: [], diagnostics: [] }
  }
  const prefs = readExtensionPreferences(agentDir)
  return discoverDurableCustomizationsInventory({
    cwd,
    agentDir,
    workspaceTrusted,
    applyPreference: (item) => applyExtensionPreference(item, prefs),
  })
}
