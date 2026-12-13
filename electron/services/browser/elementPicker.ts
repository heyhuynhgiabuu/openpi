/**
 * elementPicker.ts — drives CDP Overlay inspect mode on the browser view's
 * webContents: the user clicks an element in-page and the result is emitted to
 * the renderer as untrusted composer context. The debugger is acquired through
 * the shared cdpSession manager — DOM/Overlay domain only, mutually exclusive
 * with agent control (no Runtime.evaluate / callFunctionOn).
 */
import { z } from 'zod'

import type {
  BrowserPickResult,
  BrowserPickStartResult,
  PickedBrowserElement,
} from '../../../src/lib/ipc'
import type { CdpSession, CdpSessionManager } from './cdpSession'
import { buildElementSelector, sanitizePickedHtml } from './elementSanitize'

// CDP responses are an external boundary: parse, don't assert.
const inspectNodeParamsSchema = z.object({ backendNodeId: z.number() }).passthrough()
const describeNodeSchema = z
  .object({
    node: z
      .object({ localName: z.string().optional(), attributes: z.array(z.unknown()).optional() })
      .passthrough()
      .optional(),
  })
  .passthrough()
const outerHtmlSchema = z.object({ outerHTML: z.unknown() }).passthrough()
const boxModelSchema = z
  .object({ model: z.object({ border: z.unknown() }).passthrough().optional() })
  .passthrough()

export interface PickerDebuggerLike {
  attach(protocolVersion: string): void
  detach(): void
  isAttached(): boolean
  sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>
  on(event: string, listener: (...args: unknown[]) => void): void
  removeListener(event: string, listener: (...args: unknown[]) => void): void
}

export interface PickerWebContentsLike {
  debugger: PickerDebuggerLike
  getURL(): string
  getTitle(): string
  isDestroyed(): boolean
  on(event: string, listener: (...args: unknown[]) => void): void
  removeListener(event: string, listener: (...args: unknown[]) => void): void
}

export interface ElementPickerDeps {
  cdp: CdpSessionManager
  emit: (result: BrowserPickResult) => void
}

interface ActivePick {
  session: CdpSession
  onNavigate: (...args: unknown[]) => void
  onInput: (...args: unknown[]) => void
}

const INSPECT_HIGHLIGHT = {
  showInfo: true,
  contentColor: { r: 111, g: 168, b: 220, a: 0.35 },
  borderColor: { r: 111, g: 168, b: 220, a: 0.9 },
}

function rectFromBorder(border: unknown): PickedBrowserElement['rect'] {
  if (!Array.isArray(border) || border.length < 8) return undefined
  const xs = [0, 2, 4, 6].map((i) => Number(border[i]))
  const ys = [1, 3, 5, 7].map((i) => Number(border[i]))
  if ([...xs, ...ys].some((v) => !Number.isFinite(v))) return undefined
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(Math.max(...xs) - x),
    height: Math.round(Math.max(...ys) - y),
  }
}

export function createElementPicker(deps: ElementPickerDeps) {
  let active: ActivePick | null = null

  const finish = (pick: ActivePick, result: BrowserPickResult) => {
    if (active !== pick) return
    active = null
    const wc = pick.session.contents
    wc.removeListener('did-start-navigation', pick.onNavigate)
    wc.removeListener('before-input-event', pick.onInput)
    // Restore inspect mode first (best-effort), then always release — the
    // debugger must never stay attached after a pick. A lost session's send
    // rejects, so release still runs via .then.
    void pick.session
      .send('Overlay.setInspectMode', { mode: 'none' })
      .catch(() => undefined)
      .then(() => pick.session.release())
    deps.emit(result)
  }

  const describeNode = (raw: unknown) => {
    const parsed = describeNodeSchema.safeParse(raw)
    const node = parsed.success ? parsed.data.node : undefined
    const attrs = node?.attributes ?? []
    let id: string | null = null
    const classes: string[] = []
    for (let i = 0; i + 1 < attrs.length; i += 2) {
      if (attrs[i] === 'id') id = String(attrs[i + 1])
      else if (attrs[i] === 'class')
        classes.push(
          ...String(attrs[i + 1])
            .split(/\s+/)
            .filter(Boolean)
        )
    }
    return { tag: node?.localName?.toLowerCase() ?? 'element', id, classes }
  }

  const pickNode = async (pick: ActivePick, backendNodeId: number) => {
    const wc = pick.session.contents
    const send = pick.session.send
    try {
      const { tag, id, classes } = describeNode(await send('DOM.describeNode', { backendNodeId }))
      const outer = outerHtmlSchema.safeParse(await send('DOM.getOuterHTML', { backendNodeId }))
      let rect: PickedBrowserElement['rect']
      try {
        const box = boxModelSchema.safeParse(await send('DOM.getBoxModel', { backendNodeId }))
        rect = box.success ? rectFromBorder(box.data.model?.border) : undefined
      } catch {
        rect = undefined
      }
      const element: PickedBrowserElement = {
        url: wc.getURL().slice(0, 2048),
        title: wc.getTitle().slice(0, 512),
        selector: buildElementSelector(tag, id, classes),
        tag,
        html: sanitizePickedHtml(String(outer.success ? (outer.data.outerHTML ?? '') : '')),
      }
      if (rect) element.rect = rect
      finish(pick, { type: 'picked', element })
    } catch {
      finish(pick, { type: 'cancelled' })
    }
  }

  return {
    async start(): Promise<BrowserPickStartResult> {
      if (active) return { type: 'ok' }
      let pick: ActivePick | null = null
      const cancelPick = () => {
        if (pick) finish(pick, { type: 'cancelled' })
      }
      const acquired = deps.cdp.acquire('picker', {
        onMessage: (method, params) => {
          if (!pick) return
          if (method === 'Overlay.inspectModeCanceled') {
            finish(pick, { type: 'cancelled' })
            return
          }
          if (method !== 'Overlay.inspectNodeRequested') return
          const parsed = inspectNodeParamsSchema.safeParse(params)
          if (parsed.success) void pickNode(pick, parsed.data.backendNodeId)
        },
        onLost: cancelPick,
      })
      if (acquired.type === 'blocked') return acquired
      const session = acquired.session
      const wc = session.contents
      pick = {
        session,
        // The guest owns keyboard focus while picking, so renderer Esc handlers
        // never fire — cancel on the native input event too.
        onInput: (_event, input) => {
          const parsed = z
            .object({ type: z.string().optional(), key: z.string().optional() })
            .passthrough()
            .safeParse(input)
          if (parsed.success && parsed.data.type === 'keyDown' && parsed.data.key === 'Escape') {
            cancelPick()
          }
        },
        onNavigate: (_event, _url, _isInPlace, isMainFrame) => {
          if (isMainFrame) cancelPick()
        },
      }
      active = pick
      wc.on('did-start-navigation', pick.onNavigate)
      wc.on('before-input-event', pick.onInput)
      try {
        await session.send('DOM.enable')
        await session.send('Overlay.enable')
        await session.send('Overlay.setInspectMode', {
          mode: 'searchForNode',
          highlightConfig: INSPECT_HIGHLIGHT,
        })
      } catch {
        cancelPick()
        return { type: 'blocked', reason: 'Could not start the element picker' }
      }
      return { type: 'ok' }
    },
    cancel() {
      if (active) finish(active, { type: 'cancelled' })
    },
  }
}
