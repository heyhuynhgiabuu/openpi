/**
 * elementPicker.ts — drives CDP Overlay inspect mode on the browser view's
 * webContents: the user clicks an element in-page and the result is emitted to
 * the renderer as untrusted composer context. DOM domain only — the page must
 * never gain script execution from this surface (no Runtime.evaluate /
 * callFunctionOn). The contents are accessed through a minimal seam so the
 * picker is unit-testable with a fake.
 */
import { z } from 'zod'

import type {
  BrowserPickResult,
  BrowserPickStartResult,
  PickedBrowserElement,
} from '../../../src/lib/ipc'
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
  contents: () => PickerWebContentsLike | null
  emit: (result: BrowserPickResult) => void
}

interface ActivePick {
  contents: PickerWebContentsLike
  onMessage: (...args: unknown[]) => void
  onDetach: (...args: unknown[]) => void
  onNavigate: (...args: unknown[]) => void
  onDestroyed: (...args: unknown[]) => void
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

  const send = (wc: PickerWebContentsLike, method: string, params?: Record<string, unknown>) =>
    wc.debugger.sendCommand(method, params)

  const finish = (pick: ActivePick, result: BrowserPickResult) => {
    if (active !== pick) return
    active = null
    const wc = pick.contents
    wc.debugger.removeListener('message', pick.onMessage)
    wc.debugger.removeListener('detach', pick.onDetach)
    wc.removeListener('did-start-navigation', pick.onNavigate)
    wc.removeListener('destroyed', pick.onDestroyed)
    wc.removeListener('before-input-event', pick.onInput)
    const detach = () => {
      if (!wc.isDestroyed() && wc.debugger.isAttached()) {
        try {
          wc.debugger.detach()
        } catch {
          /* contents closing */
        }
      }
    }
    // Restore inspect mode first (best-effort), then always detach — the
    // debugger must never stay attached after a pick.
    if (!wc.isDestroyed() && wc.debugger.isAttached()) {
      void send(wc, 'Overlay.setInspectMode', { mode: 'none' })
        .catch(() => undefined)
        .then(detach)
    }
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
    const wc = pick.contents
    try {
      const { tag, id, classes } = describeNode(
        await send(wc, 'DOM.describeNode', { backendNodeId })
      )
      const outer = outerHtmlSchema.safeParse(await send(wc, 'DOM.getOuterHTML', { backendNodeId }))
      let rect: PickedBrowserElement['rect']
      try {
        const box = boxModelSchema.safeParse(await send(wc, 'DOM.getBoxModel', { backendNodeId }))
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
      const wc = deps.contents()
      if (!wc || wc.isDestroyed()) {
        return { type: 'blocked', reason: 'Open a page in the browser first' }
      }
      try {
        wc.debugger.attach('1.3')
      } catch {
        return { type: 'blocked', reason: 'Close DevTools to pick an element' }
      }
      const pick: ActivePick = {
        contents: wc,
        onMessage: (_event, method, params) => {
          if (method === 'Overlay.inspectModeCanceled') {
            finish(pick, { type: 'cancelled' })
            return
          }
          if (method !== 'Overlay.inspectNodeRequested') return
          const parsed = inspectNodeParamsSchema.safeParse(params)
          if (parsed.success) void pickNode(pick, parsed.data.backendNodeId)
        },
        // The guest owns keyboard focus while picking, so renderer Esc handlers
        // never fire — cancel on the native input event too.
        onInput: (_event, input) => {
          const parsed = z
            .object({ type: z.string().optional(), key: z.string().optional() })
            .passthrough()
            .safeParse(input)
          if (parsed.success && parsed.data.type === 'keyDown' && parsed.data.key === 'Escape') {
            finish(pick, { type: 'cancelled' })
          }
        },
        onDetach: () => finish(pick, { type: 'cancelled' }),
        onNavigate: (_event, _url, _isInPlace, isMainFrame) => {
          if (isMainFrame) finish(pick, { type: 'cancelled' })
        },
        onDestroyed: () => finish(pick, { type: 'cancelled' }),
      }
      active = pick
      wc.debugger.on('message', pick.onMessage)
      wc.debugger.on('detach', pick.onDetach)
      wc.on('did-start-navigation', pick.onNavigate)
      wc.on('destroyed', pick.onDestroyed)
      wc.on('before-input-event', pick.onInput)
      try {
        await send(wc, 'DOM.enable')
        await send(wc, 'Overlay.enable')
        await send(wc, 'Overlay.setInspectMode', {
          mode: 'searchForNode',
          highlightConfig: INSPECT_HIGHLIGHT,
        })
      } catch {
        finish(pick, { type: 'cancelled' })
        return { type: 'blocked', reason: 'Could not start the element picker' }
      }
      return { type: 'ok' }
    },
    cancel() {
      if (active) finish(active, { type: 'cancelled' })
    },
  }
}
