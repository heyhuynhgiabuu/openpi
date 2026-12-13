import { describe, expect, it } from 'vitest'
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context'
import { makeDeps } from './browserToolsWorld'

describe('openpi.browser input + page tools', () => {
  it('snapshot returns fenced uid-tagged text and populates the uid map', async () => {
    const { exec } = makeDeps({})
    const res = await exec('browser_take_snapshot', {})
    const out = res?.output?.[0]
    expect(out?.type).toBe('text')
    if (out?.type !== 'text') return
    expect(out.text).toContain('untrusted page content')
    expect(out.text).toContain('QA Heading')
    expect(out.text).toMatch(/uid=\d+/)
  })

  it('click dispatches the mouse event sequence at the box-model center', async () => {
    const { exec, world } = makeDeps({})
    await exec('browser_take_snapshot', {})
    // uids: root=1 heading=2 textbox=3 button=4 → button's backendNodeId is 103
    const res = await exec('browser_click', { uid: 4 })
    expect(res?.isError).toBeFalsy()
    const box = world.commands.find((c) => c.method === 'DOM.getBoxModel')
    expect(box?.params?.backendNodeId).toBe(103)
    const mouse = world.commands.filter((c) => c.method === 'Input.dispatchMouseEvent')
    expect(mouse.map((c) => c.params?.type)).toEqual([
      'mouseMoved',
      'mousePressed',
      'mouseReleased',
    ])
    expect(mouse[0]?.params?.x).toBe(35)
    expect(mouse[0]?.params?.y).toBe(32.5)
  })

  it('wait_for polling does not remap published uids', async () => {
    const { exec, world } = makeDeps({})
    await exec('browser_take_snapshot', {}) // publishes uid=4 → backendNodeId 103
    // The page changes under us; a remapped tree would shift every uid.
    world.setAxTree({
      nodes: [
        {
          nodeId: '9',
          backendDOMNodeId: 900,
          role: { value: 'heading' },
          name: { value: 'QA Heading' },
        },
      ],
    })
    const wait = await exec('browser_wait_for', { text: ['QA Heading'], timeout: 2000 })
    expect(wait?.isError).toBeFalsy()
    const res = await exec('browser_click', { uid: 4 })
    expect(res?.isError).toBeFalsy()
    const box = world.commands.find((c) => c.method === 'DOM.getBoxModel')
    expect(box?.params?.backendNodeId).toBe(103) // still the original snapshot's map
  })

  it('stale uid returns an error instead of dispatching', async () => {
    const { exec, world } = makeDeps({})
    const res = await exec('browser_click', { uid: 99 })
    expect(res?.isError).toBe(true)
    expect(world.commands.filter((c) => c.method.startsWith('Input.'))).toEqual([])
  })

  it('fill focuses, selects-all, and inserts text', async () => {
    const { exec, world } = makeDeps({})
    await exec('browser_take_snapshot', {})
    // textbox is uid=3 → backendNodeId 102
    const res = await exec('browser_fill', { uid: 3, value: 'hello' })
    expect(res?.isError).toBeFalsy()
    const focus = world.commands.find((c) => c.method === 'DOM.focus')
    expect(focus?.params?.backendNodeId).toBe(102)
    const methods = world.commands.map((c) => c.method)
    expect(methods).toContain('Input.insertText')
    expect(methods).toContain('Input.insertText')
    const insert = world.commands.find((c) => c.method === 'Input.insertText')
    expect(insert?.params?.text).toBe('hello')
    const keys = world.commands.filter((c) => c.method === 'Input.dispatchKeyEvent')
    expect(keys[0]?.params?.modifiers).toBe(2) // Control on non-mac
  })

  it('press_key dispatches keyDown/keyUp with modifiers', async () => {
    const { exec, world } = makeDeps({})
    const res = await exec('browser_press_key', { key: 'Control+Enter' })
    expect(res?.isError).toBeFalsy()
    const keys = world.commands.filter((c) => c.method === 'Input.dispatchKeyEvent')
    expect(keys.map((k) => k.params?.type)).toEqual(['keyDown', 'keyUp'])
    expect(keys[0]?.params?.key).toBe('Enter')
    expect(keys[0]?.params?.modifiers).toBe(2)
  })

  it('press_key accepts the Space alias', async () => {
    const { exec, world } = makeDeps({})
    const res = await exec('browser_press_key', { key: 'Space' })
    expect(res?.isError).toBeFalsy()
    const keys = world.commands.filter((c) => c.method === 'Input.dispatchKeyEvent')
    expect(keys[0]?.params?.windowsVirtualKeyCode).toBe(32)
  })

  it('press_key rejects unknown key names', async () => {
    const { exec } = makeDeps({})
    const res = await exec('browser_press_key', { key: 'NotAKey+Foo' })
    expect(res?.isError).toBe(true)
  })

  it('screenshot returns PNG image content', async () => {
    const { exec } = makeDeps({})
    const res = await exec('browser_take_screenshot', {})
    const out = res?.output?.[1]
    expect(out).toEqual({ type: 'image', data: 'iVBORw0KGgoAAAANSUhEUg==', mimeType: 'image/png' })
  })

  it('console messages ring buffer captures Runtime + Log events', async () => {
    const { exec, world } = makeDeps({})
    await exec('browser_take_snapshot', {}) // triggers session acquire + handler bind
    world.emitDbg('message', 'Runtime.consoleAPICalled', {
      type: 'error',
      args: [{ value: 'boom' }],
      stackTrace: { callFrames: [{ url: 'http://x/a.js', lineNumber: 9 }] },
    })
    world.emitDbg('message', 'Log.entryAdded', {
      entry: { level: 'warning', text: 'slow', url: 'http://x/', lineNumber: 1 },
    })
    const res = await exec('browser_list_console_messages', {})
    const out = res?.output?.[0]
    if (out?.type !== 'text') throw new Error('expected text')
    expect(out.text).toContain('boom')
    expect(out.text).toContain('slow')
    expect(out.text).toContain('http://x/a.js:9')
  })

  it('wait_for finds text and reports it', async () => {
    const { exec } = makeDeps({})
    const res = await exec('browser_wait_for', { text: ['QA Heading'], timeout: 3000 })
    expect(res?.isError).toBeFalsy()
  })

  it('wait_for times out when text never appears', async () => {
    const { exec } = makeDeps({})
    const res = await exec('browser_wait_for', { text: ['never-present-xyz'], timeout: 700 })
    expect(res?.isError).toBe(true)
  })

  it('wait_for is abortable via context signal', async () => {
    const { exec } = makeDeps({})
    const ctl = new AbortController()
    ctl.abort()
    const ctx = withAbortSignal(ctl.signal, BACKGROUND_CONTEXT)
    const res = await exec(
      'browser_wait_for',
      { text: ['never-present-xyz'], timeout: 5000 },
      7,
      ctx
    )
    expect(res?.isError).toBe(true)
  })
})
