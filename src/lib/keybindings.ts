import { KEYBINDING_CONFIG } from './keybindingConfig'
import { isMacPlatform } from './shortcutFormat'

export { KEYBINDING_CONFIG }

export type KeybindingCategory =
  | 'general'
  | 'session'
  | 'model'
  | 'navigation'
  | 'terminal'
  | 'prompt'

export const KEYBINDING_ACTION_IDS = [
  'toggleSidebar',
  'toggleOverviewPanel',
  'toggleGitPanel',
  'toggleFileTree',
  'openCustomizations',
  'openCommandPalette',
  'openFileSearch',
  'openProject',
  'archiveSession',
  'compactSession',
  'forkFromMessage',
  'newSession',
  'newWorktreeSession',
  'nextMessage',
  'nextSession',
  'nextUnreadSession',
  'previousMessage',
  'previousSession',
  'previousUnreadSession',
  'shareSession',
  'stopAutoAcceptingPermissions',
  'renameSession',
  'toggleSteps',
  'interruptAgent',
  'chooseModel',
  'cycleThinkingEffort',
  'goBack',
  'goForward',
  'addFiles',
  'openFile',
  'closeFileTab',
  'searchInFile',
  'toggleTerminal',
  'newTerminal',
  'focusComposer',
  'sendPrompt',
  'submitPrompt',
  'newlineInPrompt',
  'toggleShellMode',
  'clearInput',
  'steerMode',
  'followupMode',
] as const

export type KeybindingActionId = (typeof KEYBINDING_ACTION_IDS)[number]

export type KeybindingOverrides = Partial<Record<KeybindingActionId, string>>

export interface KeybindingDef {
  id: KeybindingActionId
  label: string
  description: string
  category: KeybindingCategory
  defaultKeys: string
}

export interface KeybindingEntry extends KeybindingDef {
  keys: string
  isModified: boolean
}

export const KEYBINDINGS_PREF_KEY = 'keybindings.overrides'
export const KEYBINDINGS_CHANGED_EVENT = 'openpi:keybindings-changed'
const LEGACY_LOCAL_STORAGE_KEY = 'openpi-keybindings'

export const CATEGORY_LABELS: Record<KeybindingCategory, string> = {
  general: 'General',
  session: 'Session',
  navigation: 'Navigation',
  terminal: 'Terminal',
  prompt: 'Prompt',
  model: 'Model and Agent',
}

export const CATEGORY_ORDER: KeybindingCategory[] = [
  'general',
  'session',
  'model',
  'navigation',
  'terminal',
  'prompt',
]

export const DEFAULT_KEYBINDINGS: KeybindingDef[] = KEYBINDING_ACTION_IDS.map((id) => ({
  id,
  ...KEYBINDING_CONFIG[id],
}))

export function splitKeyCombo(keys: string): string[] {
  return keys.split('+').map((k) => k.trim())
}

export function normalizeBinding(keys: string): string {
  if (keys === 'Unassigned') return keys

  const parts = splitKeyCombo(keys).map((part) => (part === 'Mod' ? 'Cmd' : part))
  const key = parts.at(-1) ?? ''
  const modifiers = new Set(parts.slice(0, -1))
  const orderedModifiers = ['Ctrl', 'Alt', 'Shift', 'Cmd'].filter((modifier) =>
    modifiers.has(modifier)
  )

  return [...orderedModifiers, key].join('+')
}

export function formatKeyLabel(keys: string): string {
  return keys
    .replace(/Mod/g, '⌘')
    .replace(/Ctrl/g, '⌃')
    .replace(/Shift/g, '⇧')
    .replace(/Alt/g, '⌥')
    .replace(/Cmd/g, '⌘')
    .replace(/Escape/g, 'Esc')
    .replace(/Enter/g, '↵')
    .replace(/Backspace/g, '⌫')
    .replace(/Delete/g, '⌦')
    .replace(/Tab/g, '⇥')
    .replace(/Arrow/g, '')
}

const CODE_KEY_MAP = new Map<string, string>([
  ['Backquote', '`'],
  ['Comma', ','],
  ['Period', '.'],
  ['Quote', "'"],
  ['Slash', '/'],
  ['Backslash', '\\'],
  ['BracketLeft', '['],
  ['BracketRight', ']'],
  ['Minus', '-'],
  ['Equal', '='],
  ['Semicolon', ';'],
])

function keyFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  return CODE_KEY_MAP.get(code) ?? null
}

export function keyEventToBinding(e: KeyboardEvent, mac: boolean = isMacPlatform()): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'Fn'].includes(e.key)) return null

  const parts: string[] = []
  if (e.ctrlKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  if (e.metaKey) parts.push('Cmd')

  const keyMap: Record<string, string> = {
    Escape: 'Escape',
    Enter: 'Enter',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Tab: 'Tab',
    ' ': 'Space',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    '`': '`',
    ',': ',',
    '.': '.',
    "'": "'",
    '/': '/',
    '\\': '\\',
    '[': '[',
    ']': ']',
  }

  // On macOS, Option/Alt turns printable keys into composed chars or dead keys (e.g. Option+O -> 'ø').
  // Restrict to macOS so Windows/Linux AltGr text entry (e.g. Polish AltGr+O -> 'ó') is never hijacked as a shortcut.
  const needsAltCodeFallback = mac && e.altKey && (e.key === 'Dead' || !/^[\x20-\x7e]$/.test(e.key))
  const altCodeKey = needsAltCodeFallback ? keyFromCode(e.code) : null
  const mappedKey =
    keyMap[e.key] ?? altCodeKey ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key)
  parts.push(mappedKey)

  if (parts.length === 1 && !['Escape', 'Enter'].includes(mappedKey)) return null
  return parts.join('+')
}

export function isKeybindingActionId(id: string): id is KeybindingActionId {
  return (KEYBINDING_ACTION_IDS as readonly string[]).includes(id)
}

function sanitizeKeybindingOverrides(bindings: Record<string, string>): KeybindingOverrides {
  return Object.fromEntries(
    Object.entries(bindings).filter(([id]) => isKeybindingActionId(id))
  ) as KeybindingOverrides
}

export function buildKeybindingEntries(customBindings: KeybindingOverrides): KeybindingEntry[] {
  return DEFAULT_KEYBINDINGS.map((binding) => {
    const customKeys = customBindings[binding.id]
    return {
      ...binding,
      keys: customKeys ?? binding.defaultKeys,
      isModified: Boolean(
        customKeys && normalizeBinding(customKeys) !== normalizeBinding(binding.defaultKeys)
      ),
    }
  })
}

export function findBinding(
  entries: KeybindingEntry[],
  actionId: KeybindingActionId
): string | null {
  return entries.find((entry) => entry.id === actionId)?.keys ?? null
}

/**
 * Bindings are written with macOS's `Cmd`. Off macOS, Cmd and Ctrl are the same modifier on
 * both sides, so `Shift+Cmd+R` fires on Ctrl+Shift+R (and on the Windows/Super key).
 */
function platformBinding(keys: string, mac: boolean): string {
  const normalized = normalizeBinding(keys)
  if (mac) return normalized
  return normalizeBinding(
    splitKeyCombo(normalized)
      .map((part, index, parts) => (index < parts.length - 1 && part === 'Cmd' ? 'Ctrl' : part))
      .join('+')
  )
}

export function eventMatchesBinding(
  e: KeyboardEvent,
  binding: string | null | undefined,
  mac: boolean = isMacPlatform()
): boolean {
  if (!binding || binding === 'Unassigned') return false
  const eventBinding = keyEventToBinding(e, mac)
  return (
    eventBinding !== null && platformBinding(eventBinding, mac) === platformBinding(binding, mac)
  )
}

function parseCustomKeybindings(raw: string | null): Record<string, string> {
  if (!raw) return {}

  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}

    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    )
  } catch {
    return {}
  }
}

export async function loadCustomKeybindings(): Promise<KeybindingOverrides> {
  const raw = await window.openpi.getPref(KEYBINDINGS_PREF_KEY)
  const persisted = sanitizeKeybindingOverrides(parseCustomKeybindings(raw))
  if (Object.keys(persisted).length > 0) return persisted

  const legacy = sanitizeKeybindingOverrides(
    parseCustomKeybindings(localStorage.getItem(LEGACY_LOCAL_STORAGE_KEY))
  )
  if (Object.keys(legacy).length > 0) {
    await window.openpi.setPref(KEYBINDINGS_PREF_KEY, JSON.stringify(legacy))
  }
  return legacy
}

export async function saveCustomKeybindings(bindings: KeybindingOverrides): Promise<void> {
  const next = sanitizeKeybindingOverrides(bindings)
  await window.openpi.setPref(KEYBINDINGS_PREF_KEY, JSON.stringify(next))
  window.dispatchEvent(new CustomEvent(KEYBINDINGS_CHANGED_EVENT, { detail: next }))
}
