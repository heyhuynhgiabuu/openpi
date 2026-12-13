import { describe, expect, it, vi } from 'vitest'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'
import { makeDeps } from './browserToolsWorld'

describe('openpi.browser tools', () => {
  it('registers 8 deferred tools', () => {
    const { tools } = makeDeps({})
    const names = [...tools.keys()].sort()
    expect(names).toEqual([
      'browser_click',
      'browser_fill',
      'browser_list_console_messages',
      'browser_navigate_page',
      'browser_press_key',
      'browser_take_screenshot',
      'browser_take_snapshot',
      'browser_wait_for',
    ])
    for (const t of tools.values()) expect(t.deferred).toBe(true)
  })

  it('navigates to loopback without asking; acquires control + cdp', async () => {
    const navigate = vi.fn(() => ({ type: 'ok' }))
    const { exec, bridge, world } = makeDeps({ navigate })
    const res = await exec('browser_navigate_page', { url: 'http://127.0.0.1:8080/qa' })
    expect(res?.isError).toBeFalsy()
    expect(navigate).toHaveBeenCalledWith('http://127.0.0.1:8080/qa')
    expect(bridge.isAgentControlling()).toBe(true)
    // The debugger attaches lazily on the first page-level tool call.
    await exec('browser_take_snapshot', {})
    expect(world.debug.isAttached()).toBe(true)
  })

  it('releases control when the owning run settles (watchRunSettled)', async () => {
    const { exec, bridge, settleWatches } = makeDeps({})
    const res = await exec('browser_navigate_page', { url: 'http://127.0.0.1:8080/qa' })
    expect(res?.isError).toBeFalsy()
    expect(bridge.isAgentControlling()).toBe(true)
    const settle = settleWatches.get(7)
    expect(settle).toBeDefined()
    settle?.()
    await Promise.resolve()
    expect(bridge.isAgentControlling()).toBe(false)
  })

  it('blocks file:/javascript: navigation before any ask', async () => {
    const ask = vi.fn(async () => ({ id: 'x' }))
    const navigate = vi.fn(() => ({ type: 'ok' }))
    const { exec } = makeDeps({ ask, navigate })
    const res = await exec('browser_navigate_page', { url: 'file:///etc/hosts' })
    expect(res?.isError).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('asks for external origin; deny → error, no navigation', async () => {
    const ask = vi.fn(async (_req: ExtensionUiRequest) => ({ id: 'r', value: 'Deny' }))
    const navigate = vi.fn(() => ({ type: 'ok' }))
    const { exec } = makeDeps({ ask, navigate })
    const res = await exec('browser_navigate_page', { url: 'https://external.example/' })
    expect(res?.isError).toBe(true)
    expect(ask).toHaveBeenCalledOnce()
    const req = ask.mock.calls[0]?.[0]
    expect(req?.method).toBe('select')
    if (req?.method !== 'select') throw new Error('expected select')
    expect(req.options).toContain('Allow once')
    expect(req.options).toContain('Allow for this conversation')
    expect(navigate).not.toHaveBeenCalled()
  })

  it('allow-once navigates without grant; allow-conversation stores origin grant', async () => {
    const askOnce = vi.fn(async () => ({ id: 'r', value: 'Allow once' }))
    const navigate = vi.fn(() => ({ type: 'ok' }))
    const d1 = makeDeps({ ask: askOnce, navigate })
    let res = await d1.exec('browser_navigate_page', { url: 'https://external.example/a' })
    expect(res?.isError).toBeFalsy()
    expect(d1.bridge.grantsFor(7).size).toBe(0)

    const askConv = vi.fn(async () => ({ id: 'r', value: 'Allow for this conversation' }))
    const d2 = makeDeps({ ask: askConv, navigate })
    res = await d2.exec('browser_navigate_page', { url: 'https://external.example/b' })
    expect(res?.isError).toBeFalsy()
    expect(d2.bridge.grantsFor(7).has('https://external.example')).toBe(true)
    // Second navigation to the same origin no longer asks.
    res = await d2.exec('browser_navigate_page', { url: 'https://external.example/c' })
    expect(res?.isError).toBeFalsy()
    expect(askConv).toHaveBeenCalledOnce()
  })

  it('rejects remote conversations', async () => {
    const { exec } = makeDeps({ isRemote: true })
    const res = await exec('browser_take_snapshot', {})
    expect(res?.isError).toBe(true)
    const out = res?.output?.[0]
    if (out?.type !== 'text') throw new Error('expected text')
    expect(out.text).toContain('remote')
  })

  it('contending conversation gets an error naming the holder', async () => {
    const { exec } = makeDeps({})
    await exec('browser_navigate_page', { url: 'http://127.0.0.1:8080/qa' }, 7)
    const res = await exec('browser_take_snapshot', {}, 8)
    expect(res?.isError).toBe(true)
    const out = res?.output?.[0]
    if (out?.type !== 'text') throw new Error('expected text')
    expect(out.text).toContain('7')
  })

  it('blocked navigation notes surface in the next tool result', async () => {
    const { exec, bridge } = makeDeps({})
    await exec('browser_navigate_page', { url: 'http://127.0.0.1:8080/qa' })
    expect(bridge.agentNavigationCheck('https://evil.example/').type).toBe('block')
    const res = await exec('browser_take_snapshot', {})
    const out = res?.output?.[0]
    if (out?.type !== 'text') throw new Error('expected text')
    expect(out.text).toContain('blocked navigations')
    expect(out.text).toContain('evil.example')
  })

  it('user-stop during the navigation ask → error, no grant recorded', async () => {
    const d = makeDeps({
      ask: async () => {
        d.bridge.releaseControl('user-stop')
        return { id: 'r', value: 'Allow for this conversation' }
      },
    })
    const res = await d.exec('browser_navigate_page', { url: 'https://external.example/' })
    expect(res?.isError).toBe(true)
    const out = res?.output?.[0]
    if (out?.type !== 'text') throw new Error('expected text')
    expect(out.text).toContain('released while waiting')
    expect(d.bridge.grantsFor(7).size).toBe(0)
  })

  it('navigate awaits the load: did-fail-load reports an error', async () => {
    const d = makeDeps({
      loadEvents: () =>
        d.world.emitWc('did-fail-load', null, -105, 'ERR_NAME_NOT_RESOLVED', 'http://x/', true),
    })
    const res = await d.exec('browser_navigate_page', { url: 'http://127.0.0.1:8080/qa' })
    expect(res?.isError).toBe(true)
    const out = res?.output?.[0]
    if (out?.type !== 'text') throw new Error('expected text')
    expect(out.text).toContain('ERR_NAME_NOT_RESOLVED')
  })

  it('fragment-only navigation completes via did-navigate-in-page', async () => {
    const d = makeDeps({
      loadEvents: () =>
        d.world.emitWc('did-navigate-in-page', null, 'http://127.0.0.1:8080/qa#frag', true),
    })
    const res = await d.exec('browser_navigate_page', { url: 'http://127.0.0.1:8080/qa#frag' })
    expect(res?.isError).toBeFalsy()
    const out = res?.output?.[0]
    if (out?.type !== 'text') throw new Error('expected text')
    expect(out.text).toContain('Navigated to')
  })

  it('a guard-blocked redirect during load surfaces the note as an error', async () => {
    const d = makeDeps({})
    await d.exec('browser_navigate_page', { url: 'http://127.0.0.1:8080/qa' })
    // Simulate the redirect guard recording a blocked hop mid-load.
    d.bridge.agentNavigationCheck('https://evil.example/')
    const res = await d.exec('browser_navigate_page', { url: 'http://127.0.0.1:8080/qa2' })
    expect(res?.isError).toBe(true)
    const out = res?.output?.[0]
    if (out?.type !== 'text') throw new Error('expected text')
    expect(out.text).toContain('evil.example')
  })

  it('allow-once opens a same-origin redirect window closed by finishNav', async () => {
    const askOnce = async () => ({ id: 'r', value: 'Allow once' })
    const d = makeDeps({ ask: askOnce })
    const res = await d.exec('browser_navigate_page', { url: 'https://external.example/' })
    expect(res?.isError).toBeFalsy()
    // Pending allowance ended with the navigation: grants stay empty…
    expect(d.bridge.grantsFor(7).size).toBe(0)
    // …and a later same-origin check is back to ask.
    expect(d.bridge.agentNavigationCheck('https://external.example/x').type).toBe('block')
  })

  it('after user-stop, same conversation gets the stopped error until endRun', async () => {
    const { exec, bridge } = makeDeps({})
    await exec('browser_navigate_page', { url: 'http://127.0.0.1:8080/qa' }, 7)
    bridge.releaseControl('user-stop')
    let res = await exec('browser_take_snapshot', {}, 7)
    expect(res?.isError).toBe(true)
    const out = res?.output?.[0]
    if (out?.type !== 'text') throw new Error('expected text')
    expect(out.text).toContain('stopped')
    bridge.endRun(7)
    res = await exec('browser_take_snapshot', {}, 7)
    expect(res?.isError).toBeFalsy()
  })
})
