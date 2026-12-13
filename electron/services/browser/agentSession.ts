/**
 * agentSession.ts — the `openpi.browser` tools' page layer: per-session uid →
 * backendDOMNodeId map + console ring, keyed on the CdpSession via a WeakMap.
 * All page work goes through the allowlisted session — no Runtime.evaluate.
 */
import { z } from 'zod'

import type { CdpSession, CdpSessionManager } from './cdpSession'
import { buildSnapshot, type BuiltSnapshot } from './snapshot'

export const CONSOLE_RING_MAX = 200
export const CONSOLE_TEXT_MAX = 500

export interface ConsoleEntry {
  level: string
  text: string
  location?: string
}

export interface AgentPage {
  session: CdpSession
  /** uid map from the most recent snapshot; empty until the first snapshot. */
  uids: Map<number, number>
  console: ConsoleEntry[]
  /** Whether the event domains (Page/DOM/Runtime/Log) were enabled this session. */
  enabled: boolean
  snapshot(url: string, title: string): Promise<BuiltSnapshot>
}

/** Enable the domains the agent needs (console + navigation events). Idempotent. */
export async function enableAgentDomains(page: AgentPage): Promise<void> {
  if (page.enabled) return
  page.enabled = true
  for (const m of ['DOM.enable', 'Page.enable', 'Runtime.enable', 'Log.enable']) {
    await page.session.send(m).catch(() => undefined)
  }
}

const consoleApiParamsSchema = z
  .object({
    type: z.string().optional(),
    args: z
      .array(
        z
          .object({ value: z.unknown().optional(), description: z.unknown().optional() })
          .passthrough()
      )
      .optional(),
    stackTrace: z
      .object({
        callFrames: z
          .array(
            z
              .object({ url: z.string().optional(), lineNumber: z.number().optional() })
              .passthrough()
          )
          .optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough()

const logEntryParamsSchema = z
  .object({
    entry: z
      .object({
        level: z.string().optional(),
        text: z.string().optional(),
        url: z.string().optional(),
        lineNumber: z.number().optional(),
      })
      .passthrough(),
  })
  .passthrough()

const axTreeSchema = z.object({ nodes: z.array(z.unknown()) }).passthrough()
const boxModelSchema = z
  .object({
    model: z
      .object({ border: z.array(z.number()).optional() })
      .passthrough()
      .optional(),
  })
  .passthrough()
const screenshotSchema = z.object({ data: z.string() }).passthrough()

function pushConsole(list: ConsoleEntry[], entry: ConsoleEntry): void {
  if (entry.text.length > CONSOLE_TEXT_MAX) entry.text = `${entry.text.slice(0, CONSOLE_TEXT_MAX)}…`
  list.push(entry)
  if (list.length > CONSOLE_RING_MAX) list.splice(0, list.length - CONSOLE_RING_MAX)
}

const argText = (arg: { value?: unknown; description?: unknown }): string => {
  if (typeof arg.value === 'string') return arg.value
  if (arg.value !== undefined && arg.value !== null) return JSON.stringify(arg.value)
  if (typeof arg.description === 'string') return arg.description
  return ''
}

function onCdpMessage(page: AgentPage, method: string, params: unknown): void {
  if (method === 'Runtime.consoleAPICalled') {
    const parsed = consoleApiParamsSchema.safeParse(params)
    if (!parsed.success) return
    const frame = parsed.data.stackTrace?.callFrames?.[0]
    const entry: ConsoleEntry = {
      level: parsed.data.type ?? 'log',
      text: (parsed.data.args ?? []).map(argText).filter(Boolean).join(' '),
    }
    if (frame?.url) entry.location = `${frame.url}:${frame.lineNumber ?? 0}`
    pushConsole(page.console, entry)
    return
  }
  if (method === 'Log.entryAdded') {
    const parsed = logEntryParamsSchema.safeParse(params)
    if (!parsed.success) return
    const src = parsed.data.entry
    const entry: ConsoleEntry = {
      level: src.level ?? 'log',
      text: src.text ?? '',
    }
    if (src.url) entry.location = `${src.url}:${src.lineNumber ?? 0}`
    pushConsole(page.console, entry)
    return
  }
  // A new document invalidates every backendDOMNodeId ever handed out.
  if (method === 'Page.frameNavigated' || method === 'DOM.documentUpdated') {
    page.uids.clear()
  }
}

export type AcquireAgentPageResult =
  | { type: 'ok'; page: AgentPage }
  | { type: 'blocked'; reason: string }

/** Acquire (or re-enter) the agent's CDP session + its page state from `states`. */
export function acquireAgentPage(
  cdp: CdpSessionManager,
  states: WeakMap<CdpSession, AgentPage>
): AcquireAgentPageResult {
  // The handler closes over `states`, not a specific page object: it resolves
  // the live page from `heldSession` at event time, which also covers re-entry.
  let heldSession: CdpSession | null = null
  const acquired = cdp.acquire('agent', {
    onMessage: (method, params) => {
      const page = heldSession === null ? null : states.get(heldSession)
      if (page) onCdpMessage(page, method, params)
    },
    onLost: () => undefined,
  })
  if (acquired.type === 'blocked') return acquired
  heldSession = acquired.session
  const existing = states.get(acquired.session)
  if (existing) return { type: 'ok', page: existing }
  const session = acquired.session
  const page: AgentPage = {
    session,
    uids: new Map(),
    console: [],
    enabled: false,
    async snapshot(url, title) {
      const raw = await session.send('Accessibility.getFullAXTree', { depth: -1 })
      const parsed = axTreeSchema.safeParse(raw)
      const built = buildSnapshot(parsed.success ? parsed.data : { nodes: [] }, url, title)
      this.uids.clear()
      for (const [uid, backendNodeId] of built.uids) this.uids.set(uid, backendNodeId)
      return built
    },
  }
  states.set(session, page)
  return { type: 'ok', page }
}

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

const quadCenter = (border: number[]): { x: number; y: number } => {
  const xs = [border[0] ?? 0, border[2] ?? 0, border[4] ?? 0, border[6] ?? 0]
  const ys = [border[1] ?? 0, border[3] ?? 0, border[5] ?? 0, border[7] ?? 0]
  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  }
}

export async function clickBackendNode(
  page: AgentPage,
  backendNodeId: number
): Promise<{ type: 'ok' } | { type: 'error'; reason: string }> {
  try {
    await page.session.send('DOM.scrollIntoViewIfNeeded', { backendNodeId })
  } catch {
    /* node may not need scrolling */
  }
  const box = boxModelSchema.safeParse(
    await page.session.send('DOM.getBoxModel', { backendNodeId })
  )
  const border = box.success ? box.data.model?.border : undefined
  if (!border || border.length < 8) {
    return { type: 'error', reason: 'element has no clickable box (hidden or detached)' }
  }
  const { x, y } = quadCenter(border)
  const base = { x, y, button: 'left', clickCount: 1 }
  await page.session.send('Input.dispatchMouseEvent', { ...base, type: 'mouseMoved' })
  await page.session.send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed' })
  await page.session.send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' })
  return { type: 'ok' }
}

export async function fillBackendNode(
  page: AgentPage,
  backendNodeId: number,
  value: string,
  isMac: boolean
): Promise<{ type: 'ok' } | { type: 'error'; reason: string }> {
  await page.session.send('DOM.focus', { backendNodeId })
  // Select-all replaces existing content before the text is inserted.
  const selectAll: ParsedKey = {
    key: { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 },
    modifiers: isMac ? (MODIFIER_BITS.Meta ?? 4) : 2,
  }
  await dispatchKey(page.session, selectAll)
  await page.session.send('Input.insertText', { text: value })
  return { type: 'ok' }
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

/** PNG bytes → base64, or null when CDP returned an unexpected shape. */
export async function capturePng(session: CdpSession): Promise<string | null> {
  const parsed = screenshotSchema.safeParse(
    await session.send('Page.captureScreenshot', { format: 'png' })
  )
  return parsed.success ? parsed.data.data : null
}
