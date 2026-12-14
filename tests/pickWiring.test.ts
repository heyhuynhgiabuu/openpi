import { describe, expect, it, vi } from 'vitest'

const menuTemplates: Array<Array<{ id?: string; type?: string; click?: () => void }>> = []

vi.mock('electron', () => ({
  Menu: {
    buildFromTemplate: vi.fn(
      (template: Array<{ id?: string; type?: string; click?: () => void }>) => {
        menuTemplates.push(template)
        return { popup: vi.fn() }
      }
    ),
  },
}))

import type { WebContents } from 'electron'
import { createCdpSessionManager } from '../electron/services/browser/cdpSession'
import { createPickWiring } from '../electron/services/browser/pickWiring'
import type { BrowserPickResult, BrowserPickState } from '../src/lib/ipc'

type Listener = (...args: unknown[]) => void

function makeContents(opts?: { attachThrows?: boolean; devToolsOpen?: boolean }) {
  const commands: string[] = []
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
    attach() {
      if (opts?.attachThrows) throw new Error('Debugger is already attached')
    },
    detach() {},
    isAttached: () => false,
    async sendCommand(method: string) {
      commands.push(method)
      if (method === 'DOM.describeNode') {
        return { node: { localName: 'button', attributes: ['id', 'go'] } }
      }
      if (method === 'DOM.getOuterHTML') {
        return { outerHTML: '<button id="go">Go</button>' }
      }
      if (method === 'DOM.getBoxModel') {
        return { model: { border: [0, 0, 10, 0, 10, 10, 0, 10] } }
      }
      return {}
    },
    on: bind(dbgListeners),
    removeListener: unbind(dbgListeners),
  }
  const contents = {
    debugger: debug,
    devToolsOpen: opts?.devToolsOpen ?? false,
    isDevToolsOpened() {
      return this.devToolsOpen
    },
    getURL: () => 'http://page.test/',
    getTitle: () => 'Page',
    isDestroyed: () => false,
    on: bind(wcListeners),
    removeListener: unbind(wcListeners),
  }
  const emitDbg = (event: string, ...args: unknown[]) =>
    [...(dbgListeners.get(event) ?? [])].forEach((l) => l(null, ...args))
  const emitWc = (event: string, ...args: unknown[]) =>
    [...(wcListeners.get(event) ?? [])].forEach((l) => l({}, ...args))
  // SAFETY: the fake covers only the wiring seams — debugger, devtools, url/title, listeners.
  return { contents: contents as unknown as WebContents, emitDbg, emitWc }
}

function makeWiring(world: ReturnType<typeof makeContents>) {
  const results: BrowserPickResult[] = []
  const states: BrowserPickState[] = []
  const openDevTools = vi.fn()
  const cdp = createCdpSessionManager({ contents: () => world.contents })
  const wiring = createPickWiring({
    cdp,
    emitResult: (r) => results.push(r),
    emitState: (s) => states.push(s),
    openDevTools,
  })
  return { wiring, results, states, openDevTools }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

describe('pickWiring', () => {
  it('pushes picking on start, idle when the pick finishes', async () => {
    const world = makeContents()
    const { wiring, results, states } = makeWiring(world)
    expect(await wiring.start()).toEqual({ type: 'ok' })
    expect(states).toEqual([{ type: 'picking' }])
    world.emitDbg('message', 'Overlay.inspectNodeRequested', { backendNodeId: 7 })
    await tick()
    expect(results.at(-1)?.type).toBe('picked')
    expect(states.at(-1)).toEqual({ type: 'idle' })
  })

  it('pushes blocked with the reason when the picker cannot attach', async () => {
    const world = makeContents({ attachThrows: true })
    const { wiring, states } = makeWiring(world)
    expect((await wiring.start()).type).toBe('blocked')
    expect(states).toEqual([{ type: 'blocked', reason: 'Close DevTools to pick an element' }])
  })

  it('pushes idle after a cancel', async () => {
    const world = makeContents()
    const { wiring, results, states } = makeWiring(world)
    await wiring.start()
    wiring.cancel()
    expect(results.at(-1)?.type).toBe('cancelled')
    expect(states.at(-1)).toEqual({ type: 'idle' })
  })

  it('menu pick start goes through the same state push as the toolbar', async () => {
    const world = makeContents()
    const { wiring, states } = makeWiring(world)
    wiring.attachMenu(world.contents)
    world.emitWc('context-menu', { selectionText: '', pageURL: 'http://page.test/' })
    menuTemplates
      .at(-1)
      ?.find((i) => i.id === 'openpi-pick-element')
      ?.click?.()
    await tick()
    expect(states).toContainEqual({ type: 'picking' })
  })

  it('Inspect is open-only: no call when DevTools is already open', async () => {
    const world = makeContents({ devToolsOpen: true })
    const { wiring, openDevTools } = makeWiring(world)
    wiring.attachMenu(world.contents)
    world.emitWc('context-menu', { selectionText: '', pageURL: 'http://page.test/' })
    menuTemplates
      .at(-1)
      ?.find((i) => i.id === 'openpi-inspect')
      ?.click?.()
    await tick()
    expect(openDevTools).not.toHaveBeenCalled()
  })

  it('Inspect opens DevTools when they are closed', async () => {
    const world = makeContents({ devToolsOpen: false })
    const { wiring, openDevTools } = makeWiring(world)
    wiring.attachMenu(world.contents)
    world.emitWc('context-menu', { selectionText: '', pageURL: 'http://page.test/' })
    menuTemplates
      .at(-1)
      ?.find((i) => i.id === 'openpi-inspect')
      ?.click?.()
    await tick()
    expect(openDevTools).toHaveBeenCalledTimes(1)
  })
})
