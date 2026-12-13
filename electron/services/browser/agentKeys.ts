/**
 * agentKeys.ts — key parsing/dispatch for the `openpi.browser` tools: named
 * keys + Control/Meta/Shift/Alt combos → `Input.dispatchKeyEvent` pairs.
 */
import type { CdpSession } from './cdpSession'

export interface KeySpec {
  key: string
  code: string
  windowsVirtualKeyCode: number
  text?: string
}

const NAMED_KEYS: Record<string, KeySpec> = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  ' ': { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
}

const MODIFIER_BITS: Record<string, number> = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Shift: 8 }

export interface ParsedKey {
  key: KeySpec
  modifiers: number
}

/** Parse `Enter`, `Control+Shift+ArrowLeft`, `a`, … into a key + modifier mask. */
export function parseKeyInput(input: string): ParsedKey | null {
  const parts = input.split('+')
  const keyName = parts[parts.length - 1] ?? ''
  let modifiers = 0
  for (const mod of parts.slice(0, -1)) {
    const bit = MODIFIER_BITS[mod]
    if (bit === undefined) return null
    modifiers |= bit
  }
  const named = NAMED_KEYS[keyName]
  if (named) return { key: named, modifiers }
  if (keyName.length === 1) {
    const upper = keyName.toUpperCase()
    return {
      key: {
        key: keyName,
        code: /^[A-Z]$/.test(upper) ? `Key${upper}` : keyName,
        windowsVirtualKeyCode: upper.charCodeAt(0),
        text: modifiers === 0 || modifiers === 8 ? keyName : undefined,
      },
      modifiers,
    }
  }
  return null
}

export function selectAllKey(isMac: boolean): ParsedKey {
  return {
    key: { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 },
    modifiers: isMac ? (MODIFIER_BITS.Meta ?? 4) : 2,
  }
}

export async function dispatchKey(session: CdpSession, parsed: ParsedKey): Promise<void> {
  const params: Record<string, unknown> = {
    key: parsed.key.key,
    code: parsed.key.code,
    windowsVirtualKeyCode: parsed.key.windowsVirtualKeyCode,
    modifiers: parsed.modifiers,
  }
  if (parsed.key.text !== undefined) params.text = parsed.key.text
  await session.send('Input.dispatchKeyEvent', { ...params, type: 'keyDown' })
  await session.send('Input.dispatchKeyEvent', { ...params, type: 'keyUp' })
}
