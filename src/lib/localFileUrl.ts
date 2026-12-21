import { activeWebCwd, runtimeCapabilities } from './daemon/runtimeCapabilities'

/**
 * Build a URL for an image under the active workspace. In Web mode this points
 * at the cookie-authenticated daemon `/api/files/` route scoped by `cwd`; in
 * desktop mode it emits `localfile:` so Electron main enforces containment.
 */
export function localFileUrl(filePath: string, cwd?: string): string {
  if (runtimeCapabilities().isWebMode) {
    const effectiveCwd = cwd ?? activeWebCwd()
    if (!effectiveCwd) return ''
    return `/api/files/?cwd=${encodeURIComponent(effectiveCwd)}&path=${encodeURIComponent(filePath)}`
  }
  return `localfile:///?path=${encodeURIComponent(filePath)}`
}
