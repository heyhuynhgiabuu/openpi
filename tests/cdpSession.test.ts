import { describe, expect, it, vi } from 'vitest'

import {
  createCdpSessionManager,
  isAllowedCdpMethod,
} from '../electron/services/browser/cdpSession'
import type { PickerWebContentsLike } from '../electron/services/browser/elementPicker'

type Listener = (...args: unknown[]) => void

function makeContents(options: { attachThrows?: boolean } = {}) {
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
      return {}
    },
    on: bind(dbgListeners),
    removeListener: unbind(dbgListeners),
  }
  const contents = {
    debugger: debug,
    destroyed: false,
    getURL: () => 'http://page.test/',
    getTitle: () => 'Page',
    isDestroyed() {
      return this.destroyed
    },
    on: bind(wcListeners),
    removeListener: unbind(wcListeners),
  }
  // SAFETY: the fake covers only the debugger/contents seam the manager uses.
  const typed = contents as unknown as PickerWebContentsLike
  return {
    contents: typed,
    raw: contents,
    debug,
    commands,
    emitDbg: (event: string, ...args: unknown[]) =>
      [...(dbgListeners.get(event) ?? [])].forEach((l) => l(null, ...args)),
    emitWc: (event: string, ...args: unknown[]) =>
      [...(wcListeners.get(event) ?? [])].forEach((l) => l({}, ...args)),
  }
}

describe('cdpSession manager', () => {
  it('grants exclusivity: picker while agent holds is blocked and vice versa', () => {
    const world = makeContents()
    const cdp = createCdpSessionManager({ contents: () => world.contents })
    expect(cdp.acquire('agent').type).toBe('ok')
    const pickerTry = cdp.acquire('picker')
    expect(pickerTry).toEqual({ type: 'blocked', reason: 'The agent is controlling the browser' })

    const second = makeContents()
    const cdp2 = createCdpSessionManager({ contents: () => second.contents })
    expect(cdp2.acquire('picker').type).toBe('ok')
    expect(cdp2.acquire('agent')).toEqual({
      type: 'blocked',
      reason: 'The element picker is active',
    })
  })

  it('re-acquiring as the agent returns the held session; the picker may not re-enter', () => {
    const world = makeContents()
    const cdp = createCdpSessionManager({ contents: () => world.contents })
    const first = cdp.acquire('agent')
    const again = cdp.acquire('agent')
    if (first.type !== 'ok' || again.type !== 'ok') throw new Error('expected ok')
    expect(again.session).toBe(first.session)
    expect(world.commands).toEqual([])

    const world2 = makeContents()
    const cdp2 = createCdpSessionManager({ contents: () => world2.contents })
    expect(cdp2.acquire('picker').type).toBe('ok')
    // A picker re-acquire is a restart racing a release — refuse it.
    expect(cdp2.acquire('picker')).toEqual({
      type: 'blocked',
      reason: 'The element picker is already active',
    })
  })

  it('enforces the explicit method allowlist', async () => {
    const world = makeContents()
    const cdp = createCdpSessionManager({ contents: () => world.contents })
    const res = cdp.acquire('agent')
    if (res.type !== 'ok') throw new Error('expected ok')
    const allowed = [
      'DOM.enable',
      'DOM.disable',
      'DOM.getDocument',
      'DOM.describeNode',
      'DOM.getOuterHTML',
      'DOM.getBoxModel',
      'DOM.getContentQuads',
      'DOM.focus',
      'DOM.scrollIntoViewIfNeeded',
      'Overlay.enable',
      'Overlay.disable',
      'Overlay.setInspectMode',
      'Overlay.highlightNode',
      'Overlay.hideHighlight',
      'Page.enable',
      'Page.captureScreenshot',
      'Page.getLayoutMetrics',
      'Accessibility.enable',
      'Accessibility.getFullAXTree',
      'Accessibility.queryAXTree',
      'Accessibility.getPartialAXTree',
      'Input.dispatchMouseEvent',
      'Input.dispatchKeyEvent',
      'Input.insertText',
      'Log.enable',
      'Runtime.enable',
    ]
    for (const method of allowed) {
      expect(isAllowedCdpMethod(method)).toBe(true)
      await res.session.send(method)
    }
    // Everything else rejects — in particular the methods that would execute or
    // smuggle script, mutate the DOM, or bypass the navigation policy.
    const rejected = [
      'Runtime.evaluate',
      'Runtime.callFunctionOn',
      'Runtime.compileScript',
      'Runtime.addBinding',
      'Page.addScriptToEvaluateOnNewDocument',
      'Page.setDocumentContent',
      'Page.createIsolatedWorld',
      'Page.navigate',
      'DOM.setOuterHTML',
      'DOM.setAttributeValue',
      'DOM.setAttributesAsText',
      'DOM.pushNodeByPathToFrontend',
      'DOM.resolveNode',
      'Network.enable',
      'Debugger.enable',
      'Target.attachToTarget',
      'Browser.getVersion',
      'Emulation.setTouchEmulationEnabled',
      'Input.dispatchTouchEvent',
    ]
    for (const method of rejected) {
      expect(isAllowedCdpMethod(method)).toBe(false)
      await expect(res.session.send(method)).rejects.toThrow('not allowed')
    }
    expect(world.commands.map((c) => c.method)).toEqual(allowed)
  })

  it('fans message events out to the current owner only', async () => {
    const world = makeContents()
    const cdp = createCdpSessionManager({ contents: () => world.contents })
    const pickerMessages: string[] = []
    const agentMessages: string[] = []
    const picked = cdp.acquire('picker', { onMessage: (m) => pickerMessages.push(m) })
    if (picked.type !== 'ok') throw new Error('expected ok')
    world.emitDbg('message', 'Overlay.inspectNodeRequested', { backendNodeId: 1 })
    expect(pickerMessages).toEqual(['Overlay.inspectNodeRequested'])
    picked.session.release()
    const agented = cdp.acquire('agent', { onMessage: (m) => agentMessages.push(m) })
    if (agented.type !== 'ok') throw new Error('expected ok')
    world.emitDbg('message', 'Runtime.consoleAPICalled', {})
    expect(agentMessages).toEqual(['Runtime.consoleAPICalled'])
    // The previous owner hears nothing after release.
    expect(pickerMessages).toHaveLength(1)
  })

  it('release detaches the debugger', () => {
    const world = makeContents()
    const cdp = createCdpSessionManager({ contents: () => world.contents })
    const res = cdp.acquire('agent')
    if (res.type !== 'ok') throw new Error('expected ok')
    res.session.release()
    expect(world.debug.isAttached()).toBe(false)
    expect(cdp.holder()).toBeNull()
  })

  it('contents destruction and external detach release with onLost', () => {
    const a = makeContents()
    const cdp = createCdpSessionManager({ contents: () => a.contents })
    const lost: string[] = []
    const res = cdp.acquire('agent', { onLost: (r) => lost.push(r) })
    if (res.type !== 'ok') throw new Error('expected ok')
    a.raw.destroyed = true
    a.emitWc('destroyed')
    expect(lost).toEqual(['destroyed'])
    expect(cdp.holder()).toBeNull()

    const b = makeContents()
    const cdp2 = createCdpSessionManager({ contents: () => b.contents })
    const lost2: string[] = []
    const res2 = cdp2.acquire('picker', { onLost: (r) => lost2.push(r) })
    if (res2.type !== 'ok') throw new Error('expected ok')
    b.debug.attached = false
    b.emitDbg('detach', 'target closed')
    expect(lost2).toEqual(['detached'])
    expect(cdp2.holder()).toBeNull()
  })

  it('reports blocked when attach fails (owner-aware) and when there is no contents', () => {
    const world = makeContents({ attachThrows: true })
    const cdp = createCdpSessionManager({ contents: () => world.contents })
    expect(cdp.acquire('agent')).toEqual({
      type: 'blocked',
      reason: 'Close DevTools so the agent can control the browser',
    })
    expect(cdp.acquire('picker')).toEqual({
      type: 'blocked',
      reason: 'Close DevTools to pick an element',
    })
    const empty = createCdpSessionManager({ contents: () => null })
    expect(empty.acquire('picker')).toEqual({
      type: 'blocked',
      reason: 'Open a page in the browser first',
    })
  })

  it('releaseOwner force-releases and notifies the owner', () => {
    const world = makeContents()
    const cdp = createCdpSessionManager({ contents: () => world.contents })
    const onLost = vi.fn()
    const res = cdp.acquire('agent', { onLost })
    if (res.type !== 'ok') throw new Error('expected ok')
    cdp.releaseOwner('picker', 'nope')
    expect(cdp.holder()).toBe('agent')
    cdp.releaseOwner('agent', 'user stopped the agent')
    expect(cdp.holder()).toBeNull()
    expect(world.debug.isAttached()).toBe(false)
    expect(onLost).toHaveBeenCalledWith('user stopped the agent')
  })

  it('allowlist predicate matches the enforced rule', () => {
    for (const ok of ['DOM.enable', 'Overlay.setInspectMode', 'Page.enable', 'Log.enable']) {
      expect(isAllowedCdpMethod(ok)).toBe(true)
    }
    expect(isAllowedCdpMethod('Runtime.enable')).toBe(true)
    for (const no of [
      'Runtime.evaluate',
      'Runtime.callFunctionOn',
      'Page.navigate',
      'DOM.setOuterHTML',
      'Network.enable',
    ]) {
      expect(isAllowedCdpMethod(no)).toBe(false)
    }
  })
})
