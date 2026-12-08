import type { ITheme } from '@xterm/xterm'
import type { ResolvedColorScheme } from '../../lib/colorScheme'

const DARK_TERMINAL_THEME: ITheme = {
  background: '#0d0d0d',
  foreground: '#e9e1d6',
  cursor: '#f5efe6',
  cursorAccent: '#0d0d0d',
  selectionBackground: 'rgba(245, 239, 230, 0.18)',
  black: '#161514',
  brightBlack: '#68625d',
  red: '#e06c75',
  brightRed: '#f28b94',
  green: '#98c379',
  brightGreen: '#b5d99c',
  yellow: '#e5c07b',
  brightYellow: '#f0d49c',
  blue: '#61afef',
  brightBlue: '#84c4f7',
  magenta: '#c678dd',
  brightMagenta: '#d89be8',
  cyan: '#56b6c2',
  brightCyan: '#78cbd6',
  white: '#d8d1c8',
  brightWhite: '#fff8ef',
}

const LIGHT_TERMINAL_THEME: ITheme = {
  background: '#fbf8f2',
  foreground: '#171513',
  cursor: '#171513',
  cursorAccent: '#fbf8f2',
  selectionBackground: 'rgba(23, 21, 19, 0.16)',
  black: '#171513',
  brightBlack: '#665e55',
  red: '#a61c1c',
  brightRed: '#c53030',
  green: '#166534',
  brightGreen: '#15803d',
  yellow: '#8a5600',
  brightYellow: '#a16207',
  blue: '#1d4ed8',
  brightBlue: '#2563eb',
  magenta: '#7e22ce',
  brightMagenta: '#9333ea',
  cyan: '#0e7490',
  brightCyan: '#0891b2',
  white: '#d4cdc2',
  brightWhite: '#faf7f2',
}

/** Return the xterm.js color palette matching the active Light or Dark workbench scheme. */
export function terminalThemeFor(scheme: ResolvedColorScheme): ITheme {
  return scheme === 'light' ? LIGHT_TERMINAL_THEME : DARK_TERMINAL_THEME
}
