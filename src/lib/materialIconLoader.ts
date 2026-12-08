/**
 * Lazy-loaded Material Icon Theme manifest and SVG loader table.
 *
 * Kept in a dedicated dynamic-import chunk so neither the 450 kB JSON manifest
 * nor the 237 kB `import.meta.glob` loader table bloats the renderer entry chunk.
 */

import materialIcons from 'material-icon-theme/dist/material-icons.json'

interface IconDefinition {
  iconPath?: string
}

interface MaterialIconManifest {
  iconDefinitions: Record<string, IconDefinition>
  fileExtensions: Record<string, string>
  fileNames: Record<string, string>
  folderNames: Record<string, string>
  folderNamesExpanded: Record<string, string>
  file?: string
  folder?: string
  folderExpanded?: string
}

const manifest: MaterialIconManifest = materialIcons

/** material-icon-theme is missing plain .ts extension mapping — add it here. */
const CUSTOM_EXTENSION_ICONS: Record<string, string> = {
  ts: 'typescript',
}

const iconLoaders = import.meta.glob<string>('/node_modules/material-icon-theme/icons/*.svg', {
  eager: false,
  import: 'default',
  query: '?url',
})

const resolvedUrlCache = new Map<string, string>()
const inflightLoads = new Map<string, Promise<string | null>>()

function normalizeName(name: string): string {
  return name.trim().toLowerCase()
}

function extensionCandidates(name: string): string[] {
  const normalized = normalizeName(name)
  const parts = normalized.split('.').filter(Boolean)
  const candidates: string[] = []
  for (let i = 0; i < parts.length; i += 1) {
    candidates.push(parts.slice(i).join('.'))
  }
  return candidates
}

function iconPathToModuleKey(iconPath: string | undefined): string | null {
  if (!iconPath) return null
  const fileName = iconPath.split('/').pop()
  if (!fileName) return null
  const key = `/node_modules/material-icon-theme/icons/${fileName}`
  return key in iconLoaders ? key : null
}

function iconKeyToModuleKey(iconKey: string | undefined): string | null {
  if (!iconKey) return null
  return iconPathToModuleKey(manifest.iconDefinitions[iconKey]?.iconPath)
}

export function resolveFileIconKey(name: string): string | null {
  const normalized = normalizeName(name)
  const exact = iconKeyToModuleKey(manifest.fileNames[normalized])
  if (exact) return exact

  for (const candidate of extensionCandidates(normalized)) {
    const byExtension = iconKeyToModuleKey(manifest.fileExtensions[candidate])
    if (byExtension) return byExtension
    const customKey = CUSTOM_EXTENSION_ICONS[candidate]
    if (customKey) {
      const mapped = iconKeyToModuleKey(customKey)
      if (mapped) return mapped
    }
  }

  return iconKeyToModuleKey(manifest.file) ?? iconKeyToModuleKey('file')
}

export function resolveFolderIconKey(
  name: string | undefined,
  open: boolean | undefined
): string | null {
  const normalized = normalizeName(name ?? '')
  const folderMap = open ? manifest.folderNamesExpanded : manifest.folderNames
  const named = iconKeyToModuleKey(folderMap[normalized])
  if (named) return named
  const fallbackKey = open ? manifest.folderExpanded : manifest.folder
  return iconKeyToModuleKey(fallbackKey) ?? iconKeyToModuleKey(open ? 'folder-open' : 'folder')
}

export function getCachedIconUrl(moduleKey: string): string | undefined {
  return resolvedUrlCache.get(moduleKey)
}

export function loadIconUrl(moduleKey: string): Promise<string | null> {
  const cached = resolvedUrlCache.get(moduleKey)
  if (cached !== undefined) return Promise.resolve(cached)
  const existing = inflightLoads.get(moduleKey)
  if (existing) return existing
  const loader = iconLoaders[moduleKey]
  if (!loader) return Promise.resolve(null)
  const promise = loader()
    .then((url) => {
      resolvedUrlCache.set(moduleKey, url)
      inflightLoads.delete(moduleKey)
      return url
    })
    .catch(() => {
      inflightLoads.delete(moduleKey)
      return null
    })
  inflightLoads.set(moduleKey, promise)
  return promise
}
