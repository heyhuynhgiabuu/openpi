import { describe, expect, it } from 'vitest'

import { createCdpSessionManager } from '../electron/services/browser/cdpSession'
import {
  createElementPicker,
  type PickerWebContentsLike,
} from '../electron/services/browser/elementPicker'
import type { BrowserPickResult } from '../src/lib/ipc'

type Listener = (...args: unknown[]) => void

interface FakeOptions {
  outerHTML?: string
  noBoxModel?: boolean
  attachThrows?: boolean
  sendFails?: string[]
}

function makeContents(options: FakeOptions = {}) {
  const commands: Array<{ method: string; params?: Record<string, unknown> }> = []
  const dbgListeners = new Map<string, Set<Listener>>()
  const wcListeners = new Map<string, Set<Listener>>()
  const bind = (map: Map<string, Set<Listener>>) => (event: string, listener: Listener) => {
    let set = map.get(event)
    if (!set) map.set(event, (set = new Set()))
    set.add(listener)
  }
  const unbind = (map: Map<string, Set<Listener>>) => (event: string, listener: Listener) => {
    map.get(event)?.delete(listener)
  }
  const debug = {
    attached: false,
    attach() {
      if (options.attachThrows) throw new Error('Debugger is already attached')
      this.attached = true
    },
    detach() {
      this.attached = false
    },
    isAttached() {
      return this.attached
    },
    async sendCommand(method: string, params?: Record<string, unknown>) {
      commands.push({ method, params })
      if (options.sendFails?.includes(method)) throw new Error(`${method} failed`)
      if (method === 'DOM.describeNode') {
        return {
          node: {
            localName: 'button',
            attributes: ['id', 'go', 'class', 'btn primary extra wide', 'title', 'Submit'],
          },
        }
      }
      if (method === 'DOM.getOuterHTML') {
        return {
          outerHTML: options.outerHTML ?? '<button id="go" class="btn primary">Go</button>',
        }
      }
      if (method === 'DOM.getBoxModel') {
        if (options.noBoxModel) throw new Error('node has no box model')
        return { model: { border: [10, 20, 60, 20, 60, 45, 10, 45] } }
      }
      return {}
    },
    on: bind(dbgListeners),
    removeListener: unbind(dbgListeners),
  }
  const contents = {
    debugger: debug,
    destroyed: false,
    getURL: () => 'http://page.test/index.html',
    getTitle: () => 'Page Title',
    isDestroyed() {
      return this.destroyed
    },
    on: bind(wcListeners),
    removeListener: unbind(wcListeners),
  }
  // SAFETY: the fake covers only the picker seam — debugger, url/title, destroyed, on/removeListener.
  const typed = contents as unknown as PickerWebContentsLike
  const emitDbg = (event: string, ...args: unknown[]) =>
    [...(dbgListeners.get(event) ?? [])].forEach((l) => l(null, ...args))
  // webContents listeners receive an Event first, like Electron emits it.
  const emitWc = (event: string, ...args: unknown[]) =>
    [...(wcListeners.get(event) ?? [])].forEach((l) => l({}, ...args))
  return { contents: typed, raw: contents, debug, commands, emitDbg, emitWc }
}

function makePicker(world: ReturnType<typeof makeContents>) {
  const emitted: BrowserPickResult[] = []
  const cdp = createCdpSessionManager({ contents: () => world.contents })
  const picker = createElementPicker({
    cdp,
    emit: (result) => emitted.push(result),
  })
  return { picker, emitted, cdp }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

describe('elementPicker', () => {
  it('attaches the debugger and enables inspect mode on start', async () => {
    const world = makeContents()
    const { picker } = makePicker(world)
    expect(await picker.start()).toEqual({ type: 'ok' })
    expect(world.debug.isAttached()).toBe(true)
    expect(world.commands.map((c) => c.method)).toEqual([
      'DOM.enable',
      'Overlay.enable',
      'Overlay.setInspectMode',
    ])
    expect(world.commands[2]?.params?.mode).toBe('searchForNode')
    // The picker must never execute JS in the untrusted page.
    expect(world.commands.every((c) => !c.method.startsWith('Runtime.'))).toBe(true)
  })

  it('reports blocked when the debugger cannot attach', async () => {
    const world = makeContents({ attachThrows: true })
    const { picker } = makePicker(world)
    expect(await picker.start()).toEqual({
      type: 'blocked',
      reason: 'Close DevTools to pick an element',
    })
    expect(world.debug.isAttached()).toBe(false)
  })

  it('emits a sanitized picked element and detaches on inspectNodeRequested', async () => {
    const world = makeContents({
      outerHTML:
        '<button id="go" class="btn primary" onclick="steal()"><script>evil()</script><style>.x{}</style><a href="javascript:evil()">x</a>Go</button>',
    })
    const { picker, emitted } = makePicker(world)
    await picker.start()
    world.emitDbg('message', 'Overlay.inspectNodeRequested', { backendNodeId: 42 })
    await tick()
    expect(emitted).toHaveLength(1)
    const result = emitted[0]
    expect(result?.type).toBe('picked')
    if (result?.type !== 'picked') return
    expect(result.element.selector).toBe('button#go.btn.primary.extra')
    expect(result.element.tag).toBe('button')
    expect(result.element.rect).toEqual({ x: 10, y: 20, width: 50, height: 25 })
    expect(result.element.url).toBe('http://page.test/index.html')
    expect(result.element.html).not.toContain('script')
    expect(result.element.html).not.toContain('style')
    expect(result.element.html).not.toContain('onclick')
    expect(result.element.html).toContain('href=""')
    expect(world.debug.isAttached()).toBe(false)
  })

  it('omits the rect when getBoxModel fails', async () => {
    const world = makeContents({ noBoxModel: true })
    const { picker, emitted } = makePicker(world)
    await picker.start()
    world.emitDbg('message', 'Overlay.inspectNodeRequested', { backendNodeId: 7 })
    await tick()
    const result = emitted[0]
    expect(result?.type).toBe('picked')
    if (result?.type !== 'picked') return
    expect(result.element.rect).toBeUndefined()
    expect(world.debug.isAttached()).toBe(false)
  })

  it('cancel emits cancelled and restores the debugger', async () => {
    const world = makeContents()
    const { picker, emitted } = makePicker(world)
    await picker.start()
    picker.cancel()
    expect(emitted).toEqual([{ type: 'cancelled' }])
    await tick()
    expect(world.debug.isAttached()).toBe(false)
  })

  it('main-frame navigation cancels the pick', async () => {
    const world = makeContents()
    const { picker, emitted } = makePicker(world)
    await picker.start()
    world.emitWc('did-start-navigation', 'http://other.test/', false, true)
    await tick()
    expect(emitted).toEqual([{ type: 'cancelled' }])
    expect(world.debug.isAttached()).toBe(false)
  })

  it('contents destruction cancels the pick', async () => {
    const world = makeContents()
    const { picker, emitted } = makePicker(world)
    await picker.start()
    world.raw.destroyed = true
    world.emitWc('destroyed')
    expect(emitted).toEqual([{ type: 'cancelled' }])
  })

  it('an external debugger detach cancels the pick', async () => {
    const world = makeContents()
    const { picker, emitted } = makePicker(world)
    await picker.start()
    world.debug.attached = false
    world.emitDbg('detach', 'target closed')
    expect(emitted).toEqual([{ type: 'cancelled' }])
  })

  it('Overlay.inspectModeCanceled cancels the pick and detaches', async () => {
    const world = makeContents()
    const { picker, emitted } = makePicker(world)
    await picker.start()
    world.emitDbg('message', 'Overlay.inspectModeCanceled')
    await tick()
    expect(emitted).toEqual([{ type: 'cancelled' }])
    expect(world.debug.isAttached()).toBe(false)
  })

  it('Escape via the guest before-input-event cancels while the guest owns focus', async () => {
    const world = makeContents()
    const { picker, emitted } = makePicker(world)
    await picker.start()
    world.emitWc('before-input-event', { type: 'keyDown', key: 'Escape' })
    await tick()
    expect(emitted).toEqual([{ type: 'cancelled' }])
    expect(world.debug.isAttached()).toBe(false)
    // The input listener is removed with the pick: a later Escape is inert.
    world.emitWc('before-input-event', { type: 'keyDown', key: 'Escape' })
    expect(emitted).toHaveLength(1)
  })

  it('a second start while picking is a no-op', async () => {
    const world = makeContents()
    const { picker } = makePicker(world)
    await picker.start()
    expect(await picker.start()).toEqual({ type: 'ok' })
    expect(world.commands.filter((c) => c.method === 'DOM.enable')).toHaveLength(1)
  })

  it('a restart after cancel gets a fresh session with its own events', async () => {
    const world = makeContents()
    const { picker, emitted } = makePicker(world)
    await picker.start()
    picker.cancel()
    expect(emitted).toEqual([{ type: 'cancelled' }])
    // finish() released synchronously — the debugger is already free.
    expect(world.debug.isAttached()).toBe(false)

    expect(await picker.start()).toEqual({ type: 'ok' })
    expect(world.debug.isAttached()).toBe(true)
    // The new pick receives events; a stale cleanup could not leave it detached.
    world.emitDbg('message', 'Overlay.inspectNodeRequested', { backendNodeId: 9 })
    await tick()
    expect(emitted).toHaveLength(2)
    expect(emitted[1]?.type).toBe('picked')
    expect(world.debug.isAttached()).toBe(false)
  })

  it('is blocked while the agent holds the cdp session', async () => {
    const world = makeContents()
    const { picker, cdp } = makePicker(world)
    expect(cdp.acquire('agent').type).toBe('ok')
    expect(await picker.start()).toEqual({
      type: 'blocked',
      reason: 'The agent is controlling the browser',
    })
    expect(world.commands).toEqual([])
  })

  it('blocks when there is no browser contents', async () => {
    const emitted: BrowserPickResult[] = []
    const cdp = createCdpSessionManager({ contents: () => null })
    const picker = createElementPicker({ cdp, emit: (r) => emitted.push(r) })
    expect(await picker.start()).toEqual({
      type: 'blocked',
      reason: 'Open a page in the browser first',
    })
  })
})
