import type { Input, Rectangle } from 'electron'
import type { BrowserDevicePreset, BrowserShortcut } from '../../../src/lib/ipc'

export interface DeviceSpec {
  width: number
  height: number
}

export const DEVICE_SPECS: Record<Exclude<BrowserDevicePreset, 'responsive'>, DeviceSpec> = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  desktop: { width: 1440, height: 900 },
}

export const SHORTCUT_MAP: ReadonlyMap<string, BrowserShortcut['key']> = new Map([
  ['meta+shift+p', 'command-palette'],
  ['ctrl+shift+p', 'command-palette'],
  ['meta+w', 'close-tab'],
  ['ctrl+w', 'close-tab'],
  ['meta+l', 'focus-url'],
  ['ctrl+l', 'focus-url'],
  ['meta+r', 'reload-page'],
  ['ctrl+r', 'reload-page'],
])

export function inputShortcutKey(input: Input): string | null {
  if (input.type !== 'keyDown') return null
  const parts: string[] = []
  if (input.meta) parts.push('meta')
  if (input.control) parts.push('ctrl')
  if (input.shift) parts.push('shift')
  if (input.alt) parts.push('alt')
  parts.push(input.key.toLowerCase())
  return parts.join('+')
}

export function clampRect(rect: Rectangle, container: Rectangle): Rectangle {
  const width = Math.min(rect.width, container.width)
  const height = Math.min(rect.height, container.height)
  return {
    x: Math.max(container.x, Math.min(rect.x, container.x + container.width - width)),
    y: Math.max(container.y, Math.min(rect.y, container.y + container.height - height)),
    width,
    height,
  }
}
